// Honorários: a cobrança mensal de cada cliente com honorário cadastrado.
// Gerar de novo o mesmo mês não duplica (chave cliente + competência).
import { prisma } from "../prisma.js";
import { diaLocal } from "../leads/tempo.js";
import {
  competenciaBr,
  configFinanceiro,
  diaNaCompetencia,
  hoje,
  paraData,
  paraDia,
  situacao,
} from "./base.js";

const chave = (clienteId: string, competencia: string) => `${clienteId}:${competencia}`;

/** Clientes que pagam honorário (ativos e com valor maior que zero). */
function clientesComHonorario(ids?: string[]) {
  return prisma.cliente.findMany({
    where: { ativo: true, honorario: { gt: 0 }, ...(ids?.length ? { id: { in: ids } } : {}) },
    select: { id: true, razaoSocial: true, nomeFantasia: true, codigo: true, cnpj: true, honorario: true, honorarioDiaVencimento: true },
    orderBy: { razaoSocial: "asc" },
  });
}

export async function gerarHonorarios(competencia: string, clienteIds?: string[]): Promise<{ criados: number; jaExistiam: number }> {
  const config = await configFinanceiro();
  const clientes = await clientesComHonorario(clienteIds);
  if (clientes.length === 0) return { criados: 0, jaExistiam: 0 };
  const descricao = config.descricaoHonorario.replace("{competencia}", competenciaBr(competencia));
  const { count } = await prisma.lancamentoFinanceiro.createMany({
    data: clientes.map((c) => ({
      tipo: "RECEBER" as const,
      origem: "HONORARIO",
      descricao,
      valor: c.honorario!,
      vencimento: paraData(diaNaCompetencia(competencia, c.honorarioDiaVencimento ?? config.diaVencimentoPadrao)),
      competencia,
      clienteId: c.id,
      categoriaId: config.categoriaHonorarioId,
      contaId: config.contaPadraoId,
      chaveHonorario: chave(c.id, competencia),
    })),
    skipDuplicates: true,
  });
  return { criados: count, jaExistiam: clientes.length - count };
}

/** Situação de cada cliente na competência (para a tela de honorários). */
export async function honorariosDaCompetencia(competencia: string) {
  const config = await configFinanceiro();
  const [clientes, lancamentos] = await Promise.all([
    clientesComHonorario(),
    prisma.lancamentoFinanceiro.findMany({
      where: { origem: "HONORARIO", competencia },
      include: { cliente: { select: { id: true, razaoSocial: true, nomeFantasia: true, codigo: true, cnpj: true, honorario: true, honorarioDiaVencimento: true } } },
    }),
  ]);
  const hojeDia = hoje();
  const porCliente = new Map(lancamentos.filter((l) => l.clienteId).map((l) => [l.clienteId!, l]));
  // Quem tem cobrança no mês aparece mesmo que o honorário tenha sido zerado depois.
  const todos = new Map(clientes.map((c) => [c.id, c]));
  for (const l of lancamentos) if (l.cliente && !todos.has(l.cliente.id)) todos.set(l.cliente.id, l.cliente);

  const linhas = [...todos.values()].map((c) => {
    const l = porCliente.get(c.id);
    return {
      cliente: { id: c.id, razaoSocial: c.razaoSocial, nomeFantasia: c.nomeFantasia, codigo: c.codigo, cnpj: c.cnpj },
      honorario: c.honorario ?? 0,
      diaVencimento: c.honorarioDiaVencimento ?? config.diaVencimentoPadrao,
      lancamento: l
        ? {
            id: l.id,
            valor: l.valor,
            valorPago: l.valorPago,
            vencimento: paraDia(l.vencimento),
            liquidadoEm: l.liquidadoEm ? paraDia(l.liquidadoEm) : null,
            situacao: situacao(l, hojeDia),
          }
        : null,
    };
  });
  linhas.sort((a, b) => (a.cliente.nomeFantasia || a.cliente.razaoSocial).localeCompare(b.cliente.nomeFantasia || b.cliente.razaoSocial, "pt-BR"));

  const validos = linhas.filter((l) => l.lancamento && l.lancamento.situacao !== "CANCELADO");
  return {
    competencia,
    linhas,
    totais: {
      clientes: clientes.length,
      previsto: Math.round(clientes.reduce((s, c) => s + (c.honorario ?? 0), 0) * 100) / 100,
      gerado: Math.round(validos.reduce((s, l) => s + l.lancamento!.valor, 0) * 100) / 100,
      recebido: Math.round(validos.filter((l) => l.lancamento!.situacao === "PAGO").reduce((s, l) => s + (l.lancamento!.valorPago ?? l.lancamento!.valor), 0) * 100) / 100,
      emAberto: Math.round(validos.filter((l) => l.lancamento!.situacao === "ABERTO" || l.lancamento!.situacao === "VENCIDO").reduce((s, l) => s + l.lancamento!.valor, 0) * 100) / 100,
      vencidos: validos.filter((l) => l.lancamento!.situacao === "VENCIDO").length,
      semCobranca: clientes.filter((c) => !porCliente.has(c.id)).length,
    },
  };
}

/** Rotina: no dia configurado, gera os honorários do mês (uma vez só). */
export function agendarHonorarios(): void {
  const rodar = async () => {
    const config = await configFinanceiro();
    if (!config.gerarHonorariosAuto) return;
    const agora = diaLocal(new Date());
    if (Number(agora.slice(8, 10)) < config.diaGeracao) return;
    const r = await gerarHonorarios(agora.slice(0, 7));
    if (r.criados > 0) console.log(`[financeiro] ${r.criados} honorário(s) de ${agora.slice(0, 7)} gerado(s)`);
  };
  const executar = () => void rodar().catch((erro) => console.error("[financeiro] falha ao gerar honorários", erro));
  setTimeout(executar, 60_000).unref();
  setInterval(executar, 60 * 60 * 1000).unref();
}
