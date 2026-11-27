// Importação de leads de planilha (base antiga do comercial) e reversão da
// última importação. A planilha é lida no navegador; aqui chegam as linhas já
// com as colunas identificadas. Quem já fechou, foi descartado na planilha,
// tem telefone inválido/repetido, já é lead ou é contato de cliente fica de
// fora — com o motivo, para a pessoa conferir antes de confirmar.
import type { Prisma } from "@prisma/client";
import { emitirEvento } from "../eventos.js";
import { prismaBase as db } from "../prisma.js";
import { chaveTelefone, normalizarTelefone, telefoneValido } from "../whatsapp/telefone.js";
import { PRIORIDADE_SEGMENTO, SEGMENTOS, type Segmento } from "./campanha.js";

export interface LinhaPlanilha {
  /** Número da linha na planilha (para a pessoa achar). */
  linha: number;
  nome?: string | null;
  telefone?: string | null;
  email?: string | null;
  tipo?: string | null;
  status?: string | null;
  observacao?: string | null;
}

export interface LinhaIgnorada {
  linha: number;
  nome: string;
  motivo: string;
}

export interface LinhaAceita {
  linha: number;
  nome: string;
  telefone: string;
  email: string | null;
  segmento: Segmento;
  perfil: Record<string, string>;
  observacoes: string;
}

export class RegraImportacao extends Error {}

const normal = (t: string | null | undefined) =>
  (t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

/** Status da planilha que já foram resolvidos: não se chama de novo. */
export function motivoDeFora(status: string | null | undefined): string | null {
  const s = normal(status);
  if (!s) return null;
  if (s.startsWith("FECHADO") || s.includes("CLIENTE ATIVO")) return `Já fechou (planilha: ${status!.trim()})`;
  if (s.startsWith("INVALIDO")) return "Marcado como inválido na planilha";
  if (s.includes("SEM INTERESSE") || s.includes("JA RESOLVEU")) return "Sem interesse ou já resolveu (planilha)";
  if (s.includes("CONTABILIDADE LOCAL")) return "Preferiu contabilidade local (planilha)";
  return null;
}

/** Grupo da campanha, pelo status e pelo tipo de serviço da planilha. */
export function segmentoDaLinha(status: string | null | undefined, tipo: string | null | undefined): Segmento {
  const s = normal(status);
  const t = normal(tipo);
  if (s.includes("NEGOCIA") || s.includes("AGUARDANDO")) return "negociando";
  if (s.includes("PRECO")) return "preco";
  if (t.includes("ABRIR")) return "abrir_empresa";
  if (t.includes("TROCA")) return "trocar_contabilidade";
  return "outros";
}

/** O que o formulário já disse (o assistente não pergunta de novo). */
export function perfilDoTipo(tipo: string | null | undefined): Record<string, string> {
  const t = normal(tipo);
  if (t.includes("ABRIR")) return { possuiCnpj: "Não", situacao: "Vai abrir empresa" };
  if (t.includes("TROCA")) return { possuiCnpj: "Sim", situacao: "Já tem contador e pensa em trocar" };
  if (t.includes("REGULARIZ")) return { possuiCnpj: "Sim", situacao: "Quer regularizar a empresa" };
  if (t.includes("MIGRA") || t.includes("MEI")) return { possuiCnpj: "Sim", situacao: "Quer sair do MEI / mudar de porte" };
  return {};
}

/**
 * Celular brasileiro salvo sem o 9 da frente (55 + DDD + 8 dígitos começando
 * em 6–9): completa com o 9, como o comercial faria à mão.
 */
export function comNonoDigito(telefone: string): string {
  return /^55\d{2}[6-9]\d{7}$/.test(telefone) ? `${telefone.slice(0, 4)}9${telefone.slice(4)}` : telefone;
}

const limpo = (t: string | null | undefined, max: number) => (t ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Separa as linhas em aceitas e ignoradas. `existentes` são as chaves de
 * telefone de leads já cadastrados; `contatos`, chave → nome do cliente.
 */
export function classificarLinhas(
  linhas: LinhaPlanilha[],
  existentes: Set<string>,
  contatos: Map<string, string>,
  arquivo: string
): { aceitas: LinhaAceita[]; ignoradas: LinhaIgnorada[] } {
  const aceitas: LinhaAceita[] = [];
  const ignoradas: LinhaIgnorada[] = [];
  const vistas = new Map<string, number>();

  for (const l of linhas) {
    const nome = limpo(l.nome, 200);
    const fora = (motivo: string) => ignoradas.push({ linha: l.linha, nome: nome || "(sem nome)", motivo });
    if (!nome && !l.telefone) continue; // linha vazia
    const motivo = motivoDeFora(l.status);
    if (motivo) {
      fora(motivo);
      continue;
    }
    if (nome.length < 2) {
      fora("Sem nome");
      continue;
    }
    const bruto = (l.telefone ?? "").replace(/\D/g, "");
    if (!bruto) {
      fora("Sem telefone");
      continue;
    }
    // "+1 415…" tem 11 dígitos e passaria por celular brasileiro (DDD 14).
    const internacional = /^\s*(\+|00)/.test(l.telefone ?? "") && !/^\s*(\+|00)\s*55/.test(l.telefone ?? "");
    if (internacional || !telefoneValido(bruto) || !normalizarTelefone(bruto).startsWith("55")) {
      fora(`Telefone inválido ou incompleto (${l.telefone})`);
      continue;
    }
    const telefone = comNonoDigito(normalizarTelefone(bruto));
    const chave = chaveTelefone(telefone)!;
    const repetida = vistas.get(chave);
    if (repetida !== undefined) {
      fora(`Telefone repetido na planilha (igual à linha ${repetida})`);
      continue;
    }
    vistas.set(chave, l.linha);
    if (existentes.has(chave)) {
      fora("Já existe um lead com esse telefone no sistema");
      continue;
    }
    const cliente = contatos.get(chave);
    if (cliente) {
      fora(`Número de um contato do cliente ${cliente}`);
      continue;
    }
    const email = limpo(l.email, 200).toLowerCase();
    const segmento = segmentoDaLinha(l.status, l.tipo);
    const historico = [
      l.status ? `status "${limpo(l.status, 80)}"` : "",
      l.tipo ? `serviço "${limpo(l.tipo, 80)}"` : "",
      l.observacao ? `observação "${limpo(l.observacao, 500)}"` : "",
    ].filter(Boolean);
    aceitas.push({
      linha: l.linha,
      nome,
      telefone,
      email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null,
      segmento,
      perfil: perfilDoTipo(l.tipo),
      observacoes: `Importado da planilha "${arquivo}" (linha ${l.linha}).${historico.length ? ` Na planilha: ${historico.join(" · ")}.` : ""}`,
    });
  }
  return { aceitas, ignoradas };
}

async function chavesExistentes(): Promise<{ existentes: Set<string>; contatos: Map<string, string> }> {
  const [leads, contatos] = await Promise.all([
    db.lead.findMany({ select: { telefone: true } }),
    db.contatoCliente.findMany({
      where: { ativo: true, celular: { not: null } },
      select: { celular: true, cliente: { select: { razaoSocial: true, nomeFantasia: true } } },
    }),
  ]);
  const existentes = new Set(leads.map((l) => chaveTelefone(l.telefone)).filter((c): c is string => c !== null));
  const mapa = new Map<string, string>();
  for (const c of contatos) {
    const chave = chaveTelefone(c.celular!);
    if (chave && !mapa.has(chave)) mapa.set(chave, c.cliente.nomeFantasia || c.cliente.razaoSocial);
  }
  return { existentes, contatos: mapa };
}

export interface Previa {
  totalLinhas: number;
  importar: number;
  ignorar: number;
  porSegmento: Record<Segmento, number>;
  ignoradas: LinhaIgnorada[];
  /** Amostra do que entra (para conferir as colunas). */
  amostra: Pick<LinhaAceita, "linha" | "nome" | "telefone" | "segmento">[];
}

function contarSegmentos(aceitas: LinhaAceita[]): Record<Segmento, number> {
  const porSegmento = Object.fromEntries(Object.keys(SEGMENTOS).map((s) => [s, 0])) as Record<Segmento, number>;
  for (const a of aceitas) porSegmento[a.segmento] += 1;
  return porSegmento;
}

export async function previaImportacao(linhas: LinhaPlanilha[], arquivo: string): Promise<Previa> {
  const { existentes, contatos } = await chavesExistentes();
  const { aceitas, ignoradas } = classificarLinhas(linhas, existentes, contatos, arquivo);
  return {
    totalLinhas: aceitas.length + ignoradas.length,
    importar: aceitas.length,
    ignorar: ignoradas.length,
    porSegmento: contarSegmentos(aceitas),
    ignoradas,
    amostra: aceitas.slice(0, 5).map(({ linha, nome, telefone, segmento }) => ({ linha, nome, telefone, segmento })),
  };
}

export async function importarLeads(dados: {
  linhas: LinhaPlanilha[];
  arquivo: string;
  campanhaId: string | null;
  enfileirar: boolean;
  usuarioId: string;
}) {
  const campanha = dados.campanhaId ? await db.campanhaLead.findUnique({ where: { id: dados.campanhaId } }) : null;
  if (dados.campanhaId && !campanha) throw new RegraImportacao("Campanha não encontrada");

  const { existentes, contatos } = await chavesExistentes();
  const { aceitas, ignoradas } = classificarLinhas(dados.linhas, existentes, contatos, dados.arquivo);
  if (aceitas.length === 0) throw new RegraImportacao("Nenhuma linha da planilha pode ser importada (veja os motivos na prévia)");

  // Ordem da fila: grupo mais quente primeiro e, dentro dele, a ordem da planilha.
  const ordenadas = [...aceitas].sort(
    (a, b) => PRIORIDADE_SEGMENTO.indexOf(a.segmento) - PRIORIDADE_SEGMENTO.indexOf(b.segmento) || a.linha - b.linha
  );
  const agora = Date.now();

  const resultado = await db.$transaction(async (tx) => {
    const importacao = await tx.importacaoLead.create({
      data: {
        arquivo: dados.arquivo.slice(0, 200),
        totalLinhas: aceitas.length + ignoradas.length,
        importados: 0,
        ignorados: ignoradas.length,
        resumo: ignoradas as unknown as Prisma.InputJsonValue,
        importadoPorId: dados.usuarioId,
        campanhaId: campanha?.id ?? null,
      },
    });
    const criados = await tx.lead.createManyAndReturn({
      data: ordenadas.map((a, i) => ({
        nome: a.nome,
        telefone: a.telefone,
        email: a.email,
        origem: campanha ? `Campanha: ${campanha.nome}`.slice(0, 100) : "Planilha",
        observacoes: a.observacoes,
        perfil: Object.keys(a.perfil).length ? a.perfil : undefined,
        segmento: a.segmento,
        importacaoId: importacao.id,
        campanhaId: campanha?.id ?? null,
        cadastradoPorId: dados.usuarioId,
        ...(dados.enfileirar ? { status: "NA_FILA" as const, naFilaEm: new Date(agora + i * 1000) } : {}),
      })),
      // Outro cadastro do mesmo número entre a prévia e agora: fica de fora.
      skipDuplicates: true,
      select: { id: true },
    });
    const ignoradosNaHora = ordenadas.length - criados.length;
    return tx.importacaoLead.update({
      where: { id: importacao.id },
      data: { importados: criados.length, ignorados: ignoradas.length + ignoradosNaHora },
    });
  });
  emitirEvento({ tipo: "leads" });
  return resultado;
}

/** Lead que pode sair sem deixar rastro: ninguém falou com ele ainda. */
const intocado = { status: { in: ["NOVO", "NA_FILA"] }, conversaId: null, primeiraMensagemEm: null } satisfies Prisma.LeadWhereInput;

/** A última importação ainda não revertida, com o que a reversão faria. */
export async function ultimaImportacao() {
  const importacao = await db.importacaoLead.findFirst({
    where: { revertidaEm: null },
    orderBy: { createdAt: "desc" },
    include: { importadoPor: { select: { id: true, nome: true } }, campanha: { select: { id: true, nome: true } } },
  });
  if (!importacao) return null;
  const [total, removiveis] = await Promise.all([
    db.lead.count({ where: { importacaoId: importacao.id } }),
    db.lead.count({ where: { importacaoId: importacao.id, ...intocado } }),
  ]);
  return { ...importacao, resumo: undefined, leadsAtuais: total, removiveis, jaChamados: total - removiveis };
}

export async function reverterImportacao(importacaoId: string, usuarioId: string) {
  const ultima = await db.importacaoLead.findFirst({ where: { revertidaEm: null }, orderBy: { createdAt: "desc" } });
  if (!ultima || ultima.id !== importacaoId) {
    throw new RegraImportacao("Só dá para reverter a última importação (ela pode já ter sido revertida ou existe outra mais nova)");
  }
  const resultado = await db.$transaction(async (tx) => {
    // Trava a importação: dois cliques em "Reverter" não rodam juntos.
    const marcada = await tx.importacaoLead.updateMany({
      where: { id: importacaoId, revertidaEm: null },
      data: { revertidaEm: new Date(), revertidaPorId: usuarioId },
    });
    if (marcada.count === 0) throw new RegraImportacao("Esta importação já foi revertida");
    // Quem já recebeu mensagem fica (com a conversa); o resto sai.
    const { count: removidos } = await tx.lead.deleteMany({ where: { importacaoId, ...intocado } });
    const mantidos = await tx.lead.count({ where: { importacaoId } });
    return tx.importacaoLead.update({ where: { id: importacaoId }, data: { removidos, mantidos } });
  });
  emitirEvento({ tipo: "leads" });
  return resultado;
}

export async function historicoImportacoes(limite = 10) {
  return db.importacaoLead.findMany({
    orderBy: { createdAt: "desc" },
    take: limite,
    select: {
      id: true,
      arquivo: true,
      totalLinhas: true,
      importados: true,
      ignorados: true,
      createdAt: true,
      revertidaEm: true,
      removidos: true,
      mantidos: true,
      importadoPor: { select: { id: true, nome: true } },
      revertidaPor: { select: { id: true, nome: true } },
      campanha: { select: { id: true, nome: true } },
    },
  });
}

export async function ignoradasDaImportacao(id: string): Promise<LinhaIgnorada[] | null> {
  const imp = await db.importacaoLead.findUnique({ where: { id }, select: { resumo: true } });
  if (!imp) return null;
  return Array.isArray(imp.resumo) ? (imp.resumo as unknown as LinhaIgnorada[]) : [];
}
