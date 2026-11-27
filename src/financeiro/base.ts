// Financeiro do escritório: datas, situação do lançamento, plano de contas
// padrão e configuração. Datas trafegam como "AAAA-MM-DD" e são guardadas ao
// meio-dia de Brasília, para nunca "voltar um dia" por causa do fuso.
import type { ConfiguracaoFinanceiro, LancamentoFinanceiro, Prisma, TipoLancamento } from "@prisma/client";
import { prisma } from "../prisma.js";
import { diaLocal, instanteLocal } from "../leads/tempo.js";

export const DIA = /^\d{4}-\d{2}-\d{2}$/;
export const COMPETENCIA = /^\d{4}-(0[1-9]|1[0-2])$/;

export const paraData = (dia: string) => instanteLocal(dia, "12:00");
export const paraDia = (d: Date) => diaLocal(d);
export const hoje = () => diaLocal(new Date());
export const inicioDoDia = (dia: string) => instanteLocal(dia, "00:00");
export const fimDoDia = (dia: string) => new Date(instanteLocal(dia, "00:00").getTime() + 86_400_000 - 1);
export const competenciaDe = (d: Date) => diaLocal(d).slice(0, 7);
export const arredondar = (v: number) => Math.round(v * 100) / 100;

export function ultimoDiaDoMes(competencia: string): number {
  const [a, m] = competencia.split("-").map(Number);
  return new Date(Date.UTC(a!, m!, 0)).getUTCDate();
}

/** "2026-11" + n meses. */
export function somarMesesCompetencia(competencia: string, n: number): string {
  const [a, m] = competencia.split("-").map(Number);
  const total = a! * 12 + (m! - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** Dia `dia` da competência, limitado ao último dia do mês (31 → 30/28). */
export function diaNaCompetencia(competencia: string, dia: number): string {
  const d = Math.min(Math.max(1, dia), ultimoDiaDoMes(competencia));
  return `${competencia}-${String(d).padStart(2, "0")}`;
}

/** Mesma data n meses depois (31/01 + 1 mês = 28/02). */
export function somarMeses(dia: string, n: number): string {
  return diaNaCompetencia(somarMesesCompetencia(dia.slice(0, 7), n), Number(dia.slice(8, 10)));
}

/** "2026-11" → "11/2026". */
export const competenciaBr = (c: string) => `${c.slice(5, 7)}/${c.slice(0, 4)}`;

export type Situacao = "ABERTO" | "VENCIDO" | "PAGO" | "CANCELADO";

export function situacao(l: Pick<LancamentoFinanceiro, "canceladoEm" | "liquidadoEm" | "vencimento">, hojeDia = hoje()): Situacao {
  if (l.canceladoEm) return "CANCELADO";
  if (l.liquidadoEm) return "PAGO";
  return paraDia(l.vencimento) < hojeDia ? "VENCIDO" : "ABERTO";
}

/** Filtro do Prisma para cada situação (o "vencido" depende de hoje). */
export function filtroSituacao(s: string, hojeDia = hoje()): Prisma.LancamentoFinanceiroWhereInput | null {
  const inicioHoje = inicioDoDia(hojeDia);
  switch (s) {
    case "ABERTO":
      return { canceladoEm: null, liquidadoEm: null, vencimento: { gte: inicioHoje } };
    case "VENCIDO":
      return { canceladoEm: null, liquidadoEm: null, vencimento: { lt: inicioHoje } };
    case "PENDENTE":
      return { canceladoEm: null, liquidadoEm: null };
    case "PAGO":
      return { canceladoEm: null, liquidadoEm: { not: null } };
    case "CANCELADO":
      return { canceladoEm: { not: null } };
    default:
      return null;
  }
}

/** Valor que conta no caixa: o efetivamente pago, se informado. */
export const valorRealizado = (l: Pick<LancamentoFinanceiro, "valor" | "valorPago">) => l.valorPago ?? l.valor;

/** Competência do lançamento (base da DRE). */
export const competenciaDoLancamento = (l: Pick<LancamentoFinanceiro, "competencia" | "vencimento">) =>
  l.competencia ?? competenciaDe(l.vencimento);

// ── Plano de contas / DRE ───────────────────────────────────────────────

export const GRUPOS_DRE = {
  RECEITA_SERVICOS: { rotulo: "Receita de serviços", tipo: "RECEBER" },
  OUTRAS_RECEITAS: { rotulo: "Outras receitas", tipo: "RECEBER" },
  IMPOSTOS: { rotulo: "Impostos sobre o faturamento", tipo: "PAGAR" },
  PESSOAL: { rotulo: "Despesas com pessoal", tipo: "PAGAR" },
  ADMINISTRATIVAS: { rotulo: "Despesas administrativas", tipo: "PAGAR" },
  COMERCIAIS: { rotulo: "Despesas comerciais", tipo: "PAGAR" },
  FINANCEIRAS: { rotulo: "Despesas financeiras", tipo: "PAGAR" },
  INVESTIMENTOS: { rotulo: "Investimentos", tipo: "PAGAR" },
  RETIRADAS: { rotulo: "Retiradas e distribuição de lucros", tipo: "PAGAR" },
} as const satisfies Record<string, { rotulo: string; tipo: TipoLancamento }>;

export type GrupoDre = keyof typeof GRUPOS_DRE;
export const ehGrupoDre = (v: unknown): v is GrupoDre => typeof v === "string" && v in GRUPOS_DRE;

const CATEGORIAS_PADRAO: { nome: string; tipo: TipoLancamento; grupoDre: GrupoDre }[] = [
  { nome: "Honorários contábeis", tipo: "RECEBER", grupoDre: "RECEITA_SERVICOS" },
  { nome: "Serviços avulsos (abertura, alteração, IRPF)", tipo: "RECEBER", grupoDre: "RECEITA_SERVICOS" },
  { nome: "Rendimentos financeiros", tipo: "RECEBER", grupoDre: "OUTRAS_RECEITAS" },
  { nome: "Outras receitas", tipo: "RECEBER", grupoDre: "OUTRAS_RECEITAS" },
  { nome: "Impostos sobre o faturamento (Simples/ISS)", tipo: "PAGAR", grupoDre: "IMPOSTOS" },
  { nome: "Salários e encargos", tipo: "PAGAR", grupoDre: "PESSOAL" },
  { nome: "Pró-labore", tipo: "PAGAR", grupoDre: "PESSOAL" },
  { nome: "Benefícios (VT, VR, plano de saúde)", tipo: "PAGAR", grupoDre: "PESSOAL" },
  { nome: "Aluguel e condomínio", tipo: "PAGAR", grupoDre: "ADMINISTRATIVAS" },
  { nome: "Energia, água e internet", tipo: "PAGAR", grupoDre: "ADMINISTRATIVAS" },
  { nome: "Sistemas e softwares", tipo: "PAGAR", grupoDre: "ADMINISTRATIVAS" },
  { nome: "Material de escritório", tipo: "PAGAR", grupoDre: "ADMINISTRATIVAS" },
  { nome: "Outras despesas", tipo: "PAGAR", grupoDre: "ADMINISTRATIVAS" },
  { nome: "Marketing e anúncios", tipo: "PAGAR", grupoDre: "COMERCIAIS" },
  { nome: "Tarifas bancárias e juros", tipo: "PAGAR", grupoDre: "FINANCEIRAS" },
  { nome: "Equipamentos e investimentos", tipo: "PAGAR", grupoDre: "INVESTIMENTOS" },
  { nome: "Distribuição de lucros", tipo: "PAGAR", grupoDre: "RETIRADAS" },
];

let preparado = false;

/** Na primeira vez: plano de contas padrão, uma conta e a configuração. */
export async function prepararFinanceiro(): Promise<void> {
  if (preparado) return;
  if ((await prisma.categoriaFinanceira.count()) === 0) {
    await prisma.categoriaFinanceira.createMany({ data: CATEGORIAS_PADRAO, skipDuplicates: true });
  }
  if ((await prisma.contaFinanceira.count()) === 0) {
    await prisma.contaFinanceira.createMany({ data: [{ nome: "Conta principal", tipo: "banco" }], skipDuplicates: true });
  }
  const config = await prisma.configuracaoFinanceiro.findUnique({ where: { id: 1 } });
  if (!config) {
    const [honorarios, conta] = await Promise.all([
      prisma.categoriaFinanceira.findFirst({ where: { tipo: "RECEBER", nome: "Honorários contábeis" } }),
      prisma.contaFinanceira.findFirst({ orderBy: { createdAt: "asc" } }),
    ]);
    await prisma.configuracaoFinanceiro.upsert({
      where: { id: 1 },
      create: { id: 1, categoriaHonorarioId: honorarios?.id ?? null, contaPadraoId: conta?.id ?? null },
      update: {},
    });
  }
  preparado = true;
}

export async function configFinanceiro(): Promise<ConfiguracaoFinanceiro> {
  await prepararFinanceiro();
  return (await prisma.configuracaoFinanceiro.findUnique({ where: { id: 1 } }))!;
}
