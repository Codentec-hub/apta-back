// Financeiro do escritório: contas a pagar e a receber, honorários dos
// clientes, contas bancárias, plano de contas e relatórios. Só gestão.
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { autenticar } from "../middleware/autenticar.js";
import { somenteGestao } from "../middleware/perfil.js";
import { prisma } from "../prisma.js";
import {
  COMPETENCIA,
  DIA,
  GRUPOS_DRE,
  arredondar,
  competenciaDe,
  configFinanceiro,
  diaNaCompetencia,
  ehGrupoDre,
  filtroSituacao,
  fimDoDia,
  hoje,
  inicioDoDia,
  paraData,
  paraDia,
  prepararFinanceiro,
  situacao,
  somarMeses,
  somarMesesCompetencia,
} from "../financeiro/base.js";
import { gerarHonorarios, honorariosDaCompetencia } from "../financeiro/honorarios.js";
import { dre, fluxoDeCaixa, inadimplencia, resumoDoMes, saldosDasContas } from "../financeiro/relatorios.js";

export const financeiroRouter = Router();
financeiroRouter.use("/financeiro", autenticar, somenteGestao, (_req, _res, next) => {
  prepararFinanceiro().then(() => next(), next);
});

const erro = (res: Response, status: number, mensagem: string) => res.status(status).json({ erro: mensagem });
const primeiroErro = (e: z.ZodError) => {
  const i = e.issues[0];
  return i ? `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}` : "Dados inválidos";
};

const include = {
  cliente: { select: { id: true, razaoSocial: true, nomeFantasia: true, codigo: true, cnpj: true } },
  categoriaFinanceira: { select: { id: true, nome: true, grupoDre: true } },
  conta: { select: { id: true, nome: true } },
} satisfies Prisma.LancamentoFinanceiroInclude;

type ComInclude = Prisma.LancamentoFinanceiroGetPayload<{ include: typeof include }>;

/** Formato da API: datas como "AAAA-MM-DD" e a situação calculada. */
function saida(l: ComInclude, hojeDia = hoje()) {
  return {
    ...l,
    vencimento: paraDia(l.vencimento),
    liquidadoEm: l.liquidadoEm ? paraDia(l.liquidadoEm) : null,
    competencia: l.competencia ?? competenciaDe(l.vencimento),
    situacao: situacao(l, hojeDia),
  };
}

const dia = z.string().regex(DIA, "Data inválida (use AAAA-MM-DD)");
const competencia = z.string().regex(COMPETENCIA, "Competência inválida (use AAAA-MM)");
const texto = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const id = z.string().uuid().optional().nullable().or(z.literal("").transform(() => null));

const dadosLancamento = z.object({
  descricao: z.string().trim().min(1, "Informe a descrição").max(200),
  valor: z.coerce.number().positive("O valor precisa ser maior que zero").max(100_000_000),
  vencimento: dia,
  competencia: competencia.optional().nullable().or(z.literal("").transform(() => null)),
  categoriaId: id,
  contaId: id,
  clienteId: id,
  fornecedor: texto(200),
  documento: texto(100),
  observacoes: texto(2000),
  formaPagamento: texto(50),
});

const baixaSchema = z.object({
  data: dia,
  valorPago: z.coerce.number().positive().max(100_000_000).optional().nullable(),
  contaId: id,
  formaPagamento: texto(50),
});

async function validarVinculos(d: { categoriaId?: string | null; contaId?: string | null; clienteId?: string | null }, tipo?: "PAGAR" | "RECEBER") {
  if (d.categoriaId) {
    const c = await prisma.categoriaFinanceira.findUnique({ where: { id: d.categoriaId } });
    if (!c) return "Categoria não encontrada";
    if (tipo && c.tipo !== tipo) return tipo === "RECEBER" ? "Escolha uma categoria de receita" : "Escolha uma categoria de despesa";
  }
  if (d.contaId && !(await prisma.contaFinanceira.findUnique({ where: { id: d.contaId } }))) return "Conta não encontrada";
  if (d.clienteId && !(await prisma.cliente.findUnique({ where: { id: d.clienteId } }))) return "Cliente não encontrado";
  return null;
}

// ── Lançamentos ─────────────────────────────────────────────────────────

const SITUACOES = ["ABERTO", "VENCIDO", "PENDENTE", "PAGO", "CANCELADO"];

financeiroRouter.get(
  "/financeiro/lancamentos",
  asyncHandler(async (req, res) => {
    const q = (k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]) : null);
    const hojeDia = hoje();
    const where: Prisma.LancamentoFinanceiroWhereInput[] = [];
    const tipo = q("tipo");
    if (tipo === "PAGAR" || tipo === "RECEBER") where.push({ tipo });
    const sit = q("situacao");
    if (sit && SITUACOES.includes(sit)) where.push(filtroSituacao(sit, hojeDia)!);
    else where.push({ canceladoEm: null }); // padrão: sem cancelados
    const de = q("de");
    const ate = q("ate");
    if (de && DIA.test(de)) where.push({ vencimento: { gte: inicioDoDia(de) } });
    if (ate && DIA.test(ate)) where.push({ vencimento: { lte: fimDoDia(ate) } });
    const comp = q("competencia");
    if (comp && COMPETENCIA.test(comp)) {
      where.push({
        OR: [{ competencia: comp }, { competencia: null, vencimento: { gte: inicioDoDia(`${comp}-01`), lte: fimDoDia(diaNaCompetencia(comp, 31)) } }],
      });
    }
    for (const campo of ["clienteId", "categoriaId", "contaId", "grupoId"] as const) {
      const v = q(campo);
      if (v) where.push({ [campo]: v === "nenhum" ? null : v });
    }
    if (q("origem") === "HONORARIO") where.push({ origem: "HONORARIO" });
    const busca = q("busca")?.trim();
    if (busca) {
      where.push({
        OR: [
          { descricao: { contains: busca, mode: "insensitive" } },
          { fornecedor: { contains: busca, mode: "insensitive" } },
          { documento: { contains: busca, mode: "insensitive" } },
          { cliente: { razaoSocial: { contains: busca, mode: "insensitive" } } },
          { cliente: { nomeFantasia: { contains: busca, mode: "insensitive" } } },
        ],
      });
    }
    const pagina = Math.max(0, Number(req.query.pagina) || 0);
    const porPagina = Math.min(500, Math.max(5, Number(req.query.porPagina) || 50));
    const filtro = { AND: where };
    const [lancamentos, total, todos] = await Promise.all([
      prisma.lancamentoFinanceiro.findMany({
        where: filtro,
        include,
        orderBy: [{ vencimento: "asc" }, { createdAt: "asc" }],
        skip: pagina * porPagina,
        take: porPagina,
      }),
      prisma.lancamentoFinanceiro.count({ where: filtro }),
      prisma.lancamentoFinanceiro.findMany({ where: filtro, select: { tipo: true, valor: true, valorPago: true, liquidadoEm: true, canceladoEm: true } }),
    ]);
    const somar = (t: "PAGAR" | "RECEBER", pago?: boolean) =>
      arredondar(
        todos
          .filter((l) => l.tipo === t && !l.canceladoEm && (pago === undefined || Boolean(l.liquidadoEm) === pago))
          .reduce((s, l) => s + (pago ? (l.valorPago ?? l.valor) : l.valor), 0)
      );
    res.json({
      lancamentos: lancamentos.map((l) => saida(l, hojeDia)),
      total,
      totais: {
        receber: somar("RECEBER"),
        recebido: somar("RECEBER", true),
        receberEmAberto: somar("RECEBER", false),
        pagar: somar("PAGAR"),
        pago: somar("PAGAR", true),
        pagarEmAberto: somar("PAGAR", false),
      },
    });
  })
);

financeiroRouter.get(
  "/financeiro/lancamentos/:id",
  asyncHandler(async (req, res) => {
    const l = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id }, include });
    if (!l) return erro(res, 404, "Lançamento não encontrado");
    const grupo = l.grupoId
      ? await prisma.lancamentoFinanceiro.findMany({ where: { grupoId: l.grupoId }, include, orderBy: { vencimento: "asc" } })
      : [];
    res.json({ ...saida(l), grupo: grupo.map((g) => saida(g)) });
  })
);

const criarSchema = dadosLancamento.extend({
  tipo: z.enum(["PAGAR", "RECEBER"]),
  // Já pago/recebido no cadastro.
  baixa: baixaSchema.optional().nullable(),
  // Parcelar o valor em N vezes ou repetir o mesmo valor por N meses.
  repetir: z
    .object({ modo: z.enum(["parcelas", "mensal"]), vezes: z.coerce.number().int().min(2, "Mínimo de 2 vezes").max(120, "Máximo de 120 vezes") })
    .optional()
    .nullable(),
});

financeiroRouter.post(
  "/financeiro/lancamentos",
  asyncHandler(async (req, res) => {
    const parsed = criarSchema.safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const { tipo, baixa, repetir, vencimento, competencia: comp, ...dados } = parsed.data;
    const problema = await validarVinculos({ ...dados, contaId: baixa?.contaId ?? dados.contaId }, tipo);
    if (problema) return erro(res, 400, problema);
    if (baixa && repetir) return erro(res, 400, "Parcelas e repetições são criadas em aberto; dê baixa em cada uma depois");

    const vezes = repetir?.vezes ?? 1;
    const grupoId = repetir ? randomUUID() : null;
    // Parcelas: divide o valor e joga a diferença dos centavos na última.
    const valorParcela = repetir?.modo === "parcelas" ? Math.floor((dados.valor / vezes) * 100) / 100 : dados.valor;
    const ultima = repetir?.modo === "parcelas" ? arredondar(dados.valor - valorParcela * (vezes - 1)) : dados.valor;
    const compBase = comp ?? vencimento.slice(0, 7);

    const criados = await prisma.$transaction(
      Array.from({ length: vezes }, (_, i) =>
        prisma.lancamentoFinanceiro.create({
          data: {
            ...dados,
            tipo,
            descricao: repetir ? `${dados.descricao} (${i + 1}/${vezes})` : dados.descricao,
            valor: i === vezes - 1 ? ultima : valorParcela,
            vencimento: paraData(somarMeses(vencimento, i)),
            competencia: somarMesesCompetencia(compBase, i),
            grupoId,
            parcela: repetir ? i + 1 : null,
            totalParcelas: repetir ? vezes : null,
            ...(baixa
              ? {
                  liquidadoEm: paraData(baixa.data),
                  valorPago: baixa.valorPago ?? null,
                  contaId: baixa.contaId ?? dados.contaId,
                  formaPagamento: baixa.formaPagamento ?? dados.formaPagamento,
                }
              : {}),
          },
          include,
        })
      )
    );
    res.status(201).json(criados.length === 1 ? saida(criados[0]!) : { grupoId, lancamentos: criados.map((c) => saida(c)) });
  })
);

financeiroRouter.put(
  "/financeiro/lancamentos/:id",
  asyncHandler(async (req, res) => {
    const parsed = dadosLancamento.partial().safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const atual = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id } });
    if (!atual) return erro(res, 404, "Lançamento não encontrado");
    const { vencimento, ...dados } = parsed.data;
    const problema = await validarVinculos(dados, atual.tipo);
    if (problema) return erro(res, 400, problema);
    const l = await prisma.lancamentoFinanceiro.update({
      where: { id: atual.id },
      data: { ...dados, ...(vencimento ? { vencimento: paraData(vencimento) } : {}) },
      include,
    });
    res.json(saida(l));
  })
);

/** Dá baixa (pagamento ou recebimento). */
async function baixar(ids: string[], b: z.infer<typeof baixaSchema>) {
  const ls = await prisma.lancamentoFinanceiro.findMany({ where: { id: { in: ids } } });
  if (ls.length !== ids.length) return { erro: "Lançamento não encontrado" };
  if (ls.some((l) => l.canceladoEm)) return { erro: "Há lançamento cancelado na seleção; reative antes de dar baixa" };
  if (ls.some((l) => l.liquidadoEm)) return { erro: "Há lançamento que já teve baixa na seleção" };
  if (b.valorPago && ids.length > 1) return { erro: "Valor pago diferente só dá para informar num lançamento por vez" };
  if (b.contaId && !(await prisma.contaFinanceira.findUnique({ where: { id: b.contaId } }))) return { erro: "Conta não encontrada" };
  for (const l of ls) {
    await prisma.lancamentoFinanceiro.update({
      where: { id: l.id },
      data: {
        liquidadoEm: paraData(b.data),
        valorPago: b.valorPago ?? null,
        contaId: b.contaId ?? l.contaId,
        formaPagamento: b.formaPagamento ?? l.formaPagamento,
      },
    });
  }
  return { ok: ls.length };
}

financeiroRouter.post(
  "/financeiro/lancamentos/:id/baixar",
  asyncHandler(async (req, res) => {
    const parsed = baixaSchema.safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const r = await baixar([req.params.id], parsed.data);
    if ("erro" in r) return erro(res, r.erro === "Lançamento não encontrado" ? 404 : 409, r.erro!);
    res.json(saida((await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id }, include }))!));
  })
);

financeiroRouter.post(
  "/financeiro/lancamentos/baixar-lote",
  asyncHandler(async (req, res) => {
    const parsed = baixaSchema.extend({ ids: z.array(z.string().uuid()).min(1).max(500) }).safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const { ids, ...b } = parsed.data;
    const r = await baixar([...new Set(ids)], b);
    if ("erro" in r) return erro(res, 409, r.erro!);
    res.json({ baixados: r.ok });
  })
);

financeiroRouter.post(
  "/financeiro/lancamentos/:id/estornar",
  asyncHandler(async (req, res) => {
    const l = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id } });
    if (!l) return erro(res, 404, "Lançamento não encontrado");
    if (!l.liquidadoEm) return erro(res, 409, "Este lançamento não teve baixa");
    const atualizado = await prisma.lancamentoFinanceiro.update({ where: { id: l.id }, data: { liquidadoEm: null, valorPago: null }, include });
    res.json(saida(atualizado));
  })
);

/** Lançamentos em aberto do mesmo grupo, a partir deste (para "este e os próximos"). */
async function seguintesEmAberto(l: { id: string; grupoId: string | null; vencimento: Date }) {
  if (!l.grupoId) return [l.id];
  const ls = await prisma.lancamentoFinanceiro.findMany({
    where: { grupoId: l.grupoId, liquidadoEm: null, canceladoEm: null, vencimento: { gte: l.vencimento } },
    select: { id: true },
  });
  return [...new Set([l.id, ...ls.map((x) => x.id)])];
}

financeiroRouter.post(
  "/financeiro/lancamentos/:id/cancelar",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ motivo: texto(500), seguintes: z.boolean().optional() }).safeParse(req.body ?? {});
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const l = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id } });
    if (!l) return erro(res, 404, "Lançamento não encontrado");
    if (l.liquidadoEm) return erro(res, 409, "Estorne a baixa antes de cancelar");
    if (l.canceladoEm) return erro(res, 409, "Este lançamento já está cancelado");
    const ids = parsed.data.seguintes ? await seguintesEmAberto(l) : [l.id];
    const r = await prisma.lancamentoFinanceiro.updateMany({
      where: { id: { in: ids }, liquidadoEm: null, canceladoEm: null },
      data: { canceladoEm: new Date(), motivoCancelamento: parsed.data.motivo ?? null },
    });
    res.json({ cancelados: r.count });
  })
);

financeiroRouter.post(
  "/financeiro/lancamentos/:id/reativar",
  asyncHandler(async (req, res) => {
    const l = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id } });
    if (!l) return erro(res, 404, "Lançamento não encontrado");
    if (!l.canceladoEm) return erro(res, 409, "Este lançamento não está cancelado");
    const atualizado = await prisma.lancamentoFinanceiro.update({
      where: { id: l.id },
      data: { canceladoEm: null, motivoCancelamento: null },
      include,
    });
    res.json(saida(atualizado));
  })
);

financeiroRouter.delete(
  "/financeiro/lancamentos/:id",
  asyncHandler(async (req, res) => {
    const l = await prisma.lancamentoFinanceiro.findUnique({ where: { id: req.params.id } });
    if (!l) return erro(res, 404, "Lançamento não encontrado");
    if (l.liquidadoEm) return erro(res, 409, "Estorne a baixa antes de excluir");
    // Honorário excluído voltaria na próxima geração automática: cancela-se.
    if (l.origem === "HONORARIO") return erro(res, 409, "Honorário não é excluído: use Cancelar (assim ele não é gerado de novo)");
    const ids = req.query.seguintes === "1" ? await seguintesEmAberto(l) : [l.id];
    const r = await prisma.lancamentoFinanceiro.deleteMany({ where: { id: { in: ids }, liquidadoEm: null } });
    res.json({ excluidos: r.count });
  })
);

// ── Honorários ──────────────────────────────────────────────────────────

financeiroRouter.get(
  "/financeiro/honorarios",
  asyncHandler(async (req, res) => {
    const comp = typeof req.query.competencia === "string" && COMPETENCIA.test(req.query.competencia) ? req.query.competencia : hoje().slice(0, 7);
    res.json(await honorariosDaCompetencia(comp));
  })
);

financeiroRouter.post(
  "/financeiro/honorarios/gerar",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ competencia, clienteIds: z.array(z.string().uuid()).max(5000).optional() }).safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    res.json(await gerarHonorarios(parsed.data.competencia, parsed.data.clienteIds));
  })
);

// ── Relatórios ──────────────────────────────────────────────────────────

financeiroRouter.get(
  "/financeiro/resumo",
  asyncHandler(async (req, res) => {
    const comp = typeof req.query.mes === "string" && COMPETENCIA.test(req.query.mes) ? req.query.mes : hoje().slice(0, 7);
    res.json(await resumoDoMes(comp));
  })
);

financeiroRouter.get(
  "/financeiro/fluxo",
  asyncHandler(async (req, res) => {
    const hojeDia = hoje();
    const de = typeof req.query.de === "string" && DIA.test(req.query.de) ? req.query.de : `${hojeDia.slice(0, 7)}-01`;
    const ate = typeof req.query.ate === "string" && DIA.test(req.query.ate) ? req.query.ate : somarMeses(de, 3);
    if (ate < de) return erro(res, 400, "A data final é anterior à inicial");
    const agrupar = req.query.agrupar === "dia" ? "dia" : "mes";
    if (agrupar === "dia" && Date.parse(ate) - Date.parse(de) > 370 * 86_400_000) return erro(res, 400, "Por dia, use no máximo um ano");
    res.json(await fluxoDeCaixa(de, ate, agrupar));
  })
);

financeiroRouter.get(
  "/financeiro/dre",
  asyncHandler(async (req, res) => {
    const ano = Number(req.query.ano) || Number(hoje().slice(0, 4));
    if (ano < 2000 || ano > 2100) return erro(res, 400, "Ano inválido");
    res.json(await dre(ano, req.query.regime === "caixa" ? "caixa" : "competencia"));
  })
);

financeiroRouter.get(
  "/financeiro/inadimplencia",
  asyncHandler(async (_req, res) => {
    res.json(await inadimplencia());
  })
);

// ── Categorias ──────────────────────────────────────────────────────────

financeiroRouter.get(
  "/financeiro/categorias",
  asyncHandler(async (_req, res) => {
    const [categorias, uso] = await Promise.all([
      prisma.categoriaFinanceira.findMany({ orderBy: [{ tipo: "asc" }, { nome: "asc" }] }),
      prisma.lancamentoFinanceiro.groupBy({ by: ["categoriaId"], _count: true }),
    ]);
    const usos = new Map(uso.map((u) => [u.categoriaId, u._count]));
    res.json({ categorias: categorias.map((c) => ({ ...c, lancamentos: usos.get(c.id) ?? 0 })), grupos: GRUPOS_DRE });
  })
);

const categoriaSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(100),
  tipo: z.enum(["PAGAR", "RECEBER"]),
  grupoDre: z.string().refine(ehGrupoDre, "Grupo da DRE inválido"),
  ativa: z.boolean().optional(),
});

financeiroRouter.post(
  "/financeiro/categorias",
  asyncHandler(async (req, res) => {
    const parsed = categoriaSchema.safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    if (GRUPOS_DRE[parsed.data.grupoDre as keyof typeof GRUPOS_DRE].tipo !== parsed.data.tipo) return erro(res, 400, "O grupo da DRE não combina com o tipo");
    if (await prisma.categoriaFinanceira.findUnique({ where: { tipo_nome: { tipo: parsed.data.tipo, nome: parsed.data.nome } } })) return erro(res, 409, "Já existe uma categoria com esse nome");
    res.status(201).json(await prisma.categoriaFinanceira.create({ data: parsed.data }));
  })
);

financeiroRouter.put(
  "/financeiro/categorias/:id",
  asyncHandler(async (req, res) => {
    const atual = await prisma.categoriaFinanceira.findUnique({ where: { id: req.params.id } });
    if (!atual) return erro(res, 404, "Categoria não encontrada");
    const parsed = categoriaSchema.omit({ tipo: true }).partial().safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    if (parsed.data.grupoDre && GRUPOS_DRE[parsed.data.grupoDre as keyof typeof GRUPOS_DRE].tipo !== atual.tipo) return erro(res, 400, "O grupo da DRE não combina com o tipo");
    if (parsed.data.nome && parsed.data.nome !== atual.nome && (await prisma.categoriaFinanceira.findUnique({ where: { tipo_nome: { tipo: atual.tipo, nome: parsed.data.nome } } }))) {
      return erro(res, 409, "Já existe uma categoria com esse nome");
    }
    res.json(await prisma.categoriaFinanceira.update({ where: { id: atual.id }, data: parsed.data }));
  })
);

financeiroRouter.delete(
  "/financeiro/categorias/:id",
  asyncHandler(async (req, res) => {
    const usada = await prisma.lancamentoFinanceiro.count({ where: { categoriaId: req.params.id } });
    if (usada) return erro(res, 409, `Categoria usada em ${usada} lançamento(s): desative em vez de excluir`);
    const r = await prisma.categoriaFinanceira.deleteMany({ where: { id: req.params.id } });
    if (!r.count) return erro(res, 404, "Categoria não encontrada");
    res.status(204).send();
  })
);

// ── Contas ──────────────────────────────────────────────────────────────

financeiroRouter.get(
  "/financeiro/contas",
  asyncHandler(async (_req, res) => {
    res.json(await saldosDasContas());
  })
);

const contaSchema = z.object({
  nome: z.string().trim().min(2, "Informe o nome").max(100),
  tipo: z.enum(["banco", "caixa", "outro"]).optional(),
  saldoInicial: z.coerce.number().min(-100_000_000).max(100_000_000).optional(),
  saldoInicialEm: dia.optional().nullable().or(z.literal("").transform(() => null)),
  ativa: z.boolean().optional(),
});

const dadosConta = (d: Partial<z.infer<typeof contaSchema>>) => ({
  ...d,
  ...(d.saldoInicialEm !== undefined ? { saldoInicialEm: d.saldoInicialEm ? new Date(`${d.saldoInicialEm}T00:00:00Z`) : null } : {}),
});

financeiroRouter.post(
  "/financeiro/contas",
  asyncHandler(async (req, res) => {
    const parsed = contaSchema.safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    if (await prisma.contaFinanceira.findUnique({ where: { nome: parsed.data.nome } })) return erro(res, 409, "Já existe uma conta com esse nome");
    res.status(201).json(await prisma.contaFinanceira.create({ data: dadosConta(parsed.data) as Prisma.ContaFinanceiraCreateInput }));
  })
);

financeiroRouter.put(
  "/financeiro/contas/:id",
  asyncHandler(async (req, res) => {
    const atual = await prisma.contaFinanceira.findUnique({ where: { id: req.params.id } });
    if (!atual) return erro(res, 404, "Conta não encontrada");
    const parsed = contaSchema.partial().safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    if (parsed.data.nome && parsed.data.nome !== atual.nome && (await prisma.contaFinanceira.findUnique({ where: { nome: parsed.data.nome } }))) {
      return erro(res, 409, "Já existe uma conta com esse nome");
    }
    res.json(await prisma.contaFinanceira.update({ where: { id: atual.id }, data: dadosConta(parsed.data) }));
  })
);

financeiroRouter.delete(
  "/financeiro/contas/:id",
  asyncHandler(async (req, res) => {
    const usada = await prisma.lancamentoFinanceiro.count({ where: { contaId: req.params.id } });
    if (usada) return erro(res, 409, `Conta usada em ${usada} lançamento(s): desative em vez de excluir`);
    const r = await prisma.contaFinanceira.deleteMany({ where: { id: req.params.id } });
    if (!r.count) return erro(res, 404, "Conta não encontrada");
    res.status(204).send();
  })
);

// ── Configuração ────────────────────────────────────────────────────────

financeiroRouter.get(
  "/financeiro/configuracao",
  asyncHandler(async (_req, res) => {
    res.json(await configFinanceiro());
  })
);

financeiroRouter.put(
  "/financeiro/configuracao",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        gerarHonorariosAuto: z.boolean().optional(),
        diaGeracao: z.coerce.number().int().min(1).max(28).optional(),
        diaVencimentoPadrao: z.coerce.number().int().min(1).max(31).optional(),
        descricaoHonorario: z.string().trim().min(3).max(200).optional(),
        categoriaHonorarioId: id,
        contaPadraoId: id,
      })
      .safeParse(req.body);
    if (!parsed.success) return erro(res, 400, primeiroErro(parsed.error));
    const problema = await validarVinculos({ categoriaId: parsed.data.categoriaHonorarioId, contaId: parsed.data.contaPadraoId }, "RECEBER");
    if (problema) return erro(res, 400, problema);
    await configFinanceiro();
    res.json(await prisma.configuracaoFinanceiro.update({ where: { id: 1 }, data: parsed.data }));
  })
);
