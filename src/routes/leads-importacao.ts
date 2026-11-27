// Campanhas de reativação e importação de leads por planilha (com reversão
// da última importação). Tudo aqui é da gestão.
import { Prisma } from "@prisma/client";
import type { Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { autenticar } from "../middleware/autenticar.js";
import { somenteGestao } from "../middleware/perfil.js";
import { prisma } from "../prisma.js";
import { emitirEvento } from "../eventos.js";
import { MENSAGENS_CAMPANHA_PADRAO, PRIORIDADE_SEGMENTO, SEGMENTOS, ehSegmento } from "../leads/campanha.js";
import {
  RegraImportacao,
  historicoImportacoes,
  ignoradasDaImportacao,
  importarLeads,
  previaImportacao,
  reverterImportacao,
  ultimaImportacao,
} from "../leads/importacao.js";
import { instanteLocal } from "../leads/tempo.js";

export const leadsImportacaoRouter = Router();
leadsImportacaoRouter.use(["/campanhas-leads", "/importacoes-leads"], autenticar, somenteGestao);

const primeiroErro = (e: z.ZodError) => e.issues[0]?.message ?? "Dados inválidos";

function responderRegra(res: Response, error: unknown): boolean {
  if (error instanceof RegraImportacao) {
    res.status(409).json({ erro: error.message });
    return true;
  }
  return false;
}

// ── Campanhas ───────────────────────────────────────────────────────────

const DIA = /^\d{4}-\d{2}-\d{2}$/;

const campanhaSchema = z.object({
  nome: z.string().trim().min(2, "Dê um nome à campanha").max(100),
  condicao: z.string().trim().max(300).optional().nullable(),
  // "AAAA-MM-DD": vale até o fim desse dia.
  validaAte: z.string().regex(DIA, "Data de validade inválida").optional().nullable().or(z.literal("")),
  mensagens: z.record(z.string(), z.string().max(1000)).optional().nullable(),
  instrucoes: z.string().trim().max(2000).optional().nullable(),
  ativa: z.boolean().optional(),
});

function dadosCampanha(d: z.infer<typeof campanhaSchema>) {
  const mensagens = d.mensagens
    ? Object.fromEntries(Object.entries(d.mensagens).filter(([k, v]) => ehSegmento(k) && v.trim()).map(([k, v]) => [k, v.trim()]))
    : undefined;
  return {
    nome: d.nome,
    condicao: d.condicao || null,
    validaAte: d.validaAte ? instanteLocal(d.validaAte, "23:59") : null,
    ...(mensagens !== undefined ? { mensagens: Object.keys(mensagens).length ? (mensagens as Prisma.InputJsonValue) : undefined } : {}),
    instrucoes: d.instrucoes || null,
    ...(d.ativa !== undefined ? { ativa: d.ativa } : {}),
  };
}

leadsImportacaoRouter.get(
  "/campanhas-leads/padroes",
  asyncHandler(async (_req, res) => {
    res.json({ segmentos: SEGMENTOS, ordem: PRIORIDADE_SEGMENTO, mensagens: MENSAGENS_CAMPANHA_PADRAO });
  })
);

leadsImportacaoRouter.get(
  "/campanhas-leads",
  asyncHandler(async (_req, res) => {
    const campanhas = await prisma.campanhaLead.findMany({ orderBy: { createdAt: "desc" } });
    const contagem = await prisma.lead.groupBy({ by: ["campanhaId", "status"], where: { campanhaId: { not: null } }, _count: true });
    res.json(
      campanhas.map((c) => {
        const porStatus: Record<string, number> = {};
        for (const g of contagem) if (g.campanhaId === c.id) porStatus[g.status] = g._count;
        return { ...c, porStatus, total: Object.values(porStatus).reduce((s, n) => s + n, 0) };
      })
    );
  })
);

leadsImportacaoRouter.post(
  "/campanhas-leads",
  asyncHandler(async (req, res) => {
    const parsed = campanhaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ erro: primeiroErro(parsed.error) });
      return;
    }
    res.status(201).json(await prisma.campanhaLead.create({ data: dadosCampanha(parsed.data) }));
  })
);

leadsImportacaoRouter.put(
  "/campanhas-leads/:id",
  asyncHandler(async (req, res) => {
    const parsed = campanhaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ erro: primeiroErro(parsed.error) });
      return;
    }
    const existe = await prisma.campanhaLead.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!existe) {
      res.status(404).json({ erro: "Campanha não encontrada" });
      return;
    }
    const dados = dadosCampanha(parsed.data);
    // Sem textos próprios = volta aos padrões (Prisma.DbNull limpa o JSON).
    const mensagens = parsed.data.mensagens !== undefined && dados.mensagens === undefined ? { mensagens: Prisma.DbNull } : {};
    res.json(await prisma.campanhaLead.update({ where: { id: req.params.id }, data: { ...dados, ...mensagens } }));
  })
);

/** Coloca na fila todos os leads da campanha que ainda não foram chamados. */
leadsImportacaoRouter.post(
  "/campanhas-leads/:id/enfileirar",
  asyncHandler(async (req, res) => {
    const leads = await prisma.lead.findMany({
      where: { campanhaId: req.params.id, status: "NOVO", conversaId: null },
      select: { id: true, segmento: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    const prioridade = (s: string | null) => (ehSegmento(s) ? PRIORIDADE_SEGMENTO.indexOf(s) : PRIORIDADE_SEGMENTO.length);
    leads.sort((a, b) => prioridade(a.segmento) - prioridade(b.segmento));
    const agora = Date.now();
    let enfileirados = 0;
    for (const [i, l] of leads.entries()) {
      // Só quem continua "Novo" (alguém pode ter mexido no meio).
      const r = await prisma.lead.updateMany({
        where: { id: l.id, status: "NOVO" },
        data: { status: "NA_FILA", naFilaEm: new Date(agora + i * 1000) },
      });
      enfileirados += r.count;
    }
    emitirEvento({ tipo: "leads" });
    res.json({ enfileirados });
  })
);

// ── Importação ──────────────────────────────────────────────────────────

const texto = (max: number) => z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, max)).optional().nullable();

const linhasSchema = z
  .array(
    z.object({
      linha: z.number().int().min(1),
      nome: texto(300),
      telefone: texto(60),
      email: texto(300),
      tipo: texto(200),
      status: texto(200),
      observacao: texto(2000),
    })
  )
  .min(1, "A planilha não tem linhas")
  .max(5000, "Importe no máximo 5.000 linhas por vez");

const importacaoSchema = z.object({
  arquivo: z.string().trim().min(1).max(200),
  linhas: linhasSchema,
});

leadsImportacaoRouter.post(
  "/importacoes-leads/previa",
  asyncHandler(async (req, res) => {
    const parsed = importacaoSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ erro: primeiroErro(parsed.error) });
      return;
    }
    res.json(await previaImportacao(parsed.data.linhas, parsed.data.arquivo));
  })
);

leadsImportacaoRouter.post(
  "/importacoes-leads",
  asyncHandler(async (req, res) => {
    const parsed = importacaoSchema
      .extend({ campanhaId: z.string().uuid().optional().nullable(), enfileirar: z.boolean().optional() })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ erro: primeiroErro(parsed.error) });
      return;
    }
    try {
      const importacao = await importarLeads({
        linhas: parsed.data.linhas,
        arquivo: parsed.data.arquivo,
        campanhaId: parsed.data.campanhaId ?? null,
        enfileirar: parsed.data.enfileirar === true,
        usuarioId: req.usuario!.usuarioId,
      });
      res.status(201).json({ ...importacao, resumo: undefined });
    } catch (error) {
      if (!responderRegra(res, error)) throw error;
    }
  })
);

leadsImportacaoRouter.get(
  "/importacoes-leads",
  asyncHandler(async (_req, res) => {
    const [ultima, historico] = await Promise.all([ultimaImportacao(), historicoImportacoes()]);
    res.json({ ultima, historico });
  })
);

leadsImportacaoRouter.get(
  "/importacoes-leads/:id/ignoradas",
  asyncHandler(async (req, res) => {
    const linhas = await ignoradasDaImportacao(req.params.id);
    if (!linhas) {
      res.status(404).json({ erro: "Importação não encontrada" });
      return;
    }
    res.json(linhas);
  })
);

leadsImportacaoRouter.post(
  "/importacoes-leads/:id/reverter",
  asyncHandler(async (req, res) => {
    try {
      res.json(await reverterImportacao(req.params.id, req.usuario!.usuarioId));
    } catch (error) {
      if (!responderRegra(res, error)) throw error;
    }
  })
);
