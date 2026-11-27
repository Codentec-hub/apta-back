// Relatórios do financeiro: resumo do mês, saldos das contas, fluxo de caixa,
// DRE e inadimplência. Lançamentos cancelados nunca entram.
import type { LancamentoFinanceiro } from "@prisma/client";
import { prisma } from "../prisma.js";
import {
  GRUPOS_DRE,
  type GrupoDre,
  arredondar,
  competenciaDe,
  competenciaDoLancamento,
  diaNaCompetencia,
  ehGrupoDre,
  fimDoDia,
  hoje,
  inicioDoDia,
  paraDia,
  situacao,
  somarMesesCompetencia,
  ultimoDiaDoMes,
  valorRealizado,
} from "./base.js";

const soma = (ls: LancamentoFinanceiro[], f: (l: LancamentoFinanceiro) => number = (l) => l.valor) =>
  arredondar(ls.reduce((s, l) => s + f(l), 0));

/** Saldo de cada conta: saldo inicial + entradas − saídas baixadas até `ate` (inclusive). */
export async function saldosDasContas(ate?: string) {
  const contas = await prisma.contaFinanceira.findMany({ orderBy: [{ ativa: "desc" }, { nome: "asc" }] });
  const baixados = await prisma.lancamentoFinanceiro.findMany({
    where: { canceladoEm: null, liquidadoEm: { not: null, ...(ate ? { lte: fimDoDia(ate) } : {}) }, contaId: { not: null } },
    select: { contaId: true, tipo: true, valor: true, valorPago: true, liquidadoEm: true },
  });
  return contas.map((c) => {
    const desde = c.saldoInicialEm ? paraDia(c.saldoInicialEm) : null;
    let saldo = c.saldoInicial;
    for (const l of baixados) {
      if (l.contaId !== c.id) continue;
      if (desde && paraDia(l.liquidadoEm!) < desde) continue;
      saldo += (l.tipo === "RECEBER" ? 1 : -1) * (l.valorPago ?? l.valor);
    }
    return { id: c.id, nome: c.nome, tipo: c.tipo, ativa: c.ativa, saldoInicial: c.saldoInicial, saldoInicialEm: desde, saldo: arredondar(saldo) };
  });
}

/** Lançamentos baixados sem conta (entram no total, mas não numa conta). */
async function saldoSemConta(ate?: string) {
  const ls = await prisma.lancamentoFinanceiro.findMany({
    where: { canceladoEm: null, contaId: null, liquidadoEm: { not: null, ...(ate ? { lte: fimDoDia(ate) } : {}) } },
  });
  return soma(ls, (l) => (l.tipo === "RECEBER" ? 1 : -1) * valorRealizado(l));
}

export async function resumoDoMes(competencia: string) {
  const hojeDia = hoje();
  const inicio = inicioDoDia(`${competencia}-01`);
  const fim = fimDoDia(diaNaCompetencia(competencia, 31));
  const [doMes, baixadosNoMes, vencidos, proximos, contas, semConta] = await Promise.all([
    prisma.lancamentoFinanceiro.findMany({ where: { canceladoEm: null, vencimento: { gte: inicio, lte: fim } } }),
    prisma.lancamentoFinanceiro.findMany({ where: { canceladoEm: null, liquidadoEm: { gte: inicio, lte: fim } } }),
    prisma.lancamentoFinanceiro.findMany({ where: { canceladoEm: null, liquidadoEm: null, vencimento: { lt: inicioDoDia(hojeDia) } } }),
    prisma.lancamentoFinanceiro.findMany({
      where: { canceladoEm: null, liquidadoEm: null, vencimento: { gte: inicioDoDia(hojeDia), lte: fimDoDia(diaMais(hojeDia, 7)) } },
      include: { cliente: { select: { id: true, razaoSocial: true, nomeFantasia: true } } },
      orderBy: { vencimento: "asc" },
      take: 15,
    }),
    saldosDasContas(),
    saldoSemConta(),
  ]);
  const lado = (tipo: "RECEBER" | "PAGAR") => {
    const ls = doMes.filter((l) => l.tipo === tipo);
    const pagos = ls.filter((l) => l.liquidadoEm);
    const pendentes = ls.filter((l) => !l.liquidadoEm);
    return {
      previsto: soma(ls),
      realizado: soma(pagos, valorRealizado),
      emAberto: soma(pendentes),
      vencido: soma(pendentes.filter((l) => situacao(l, hojeDia) === "VENCIDO")),
      quantidade: ls.length,
    };
  };
  const despesasPorCategoria = new Map<string, number>();
  const categorias = new Map((await prisma.categoriaFinanceira.findMany()).map((c) => [c.id, c.nome]));
  for (const l of doMes.filter((x) => x.tipo === "PAGAR")) {
    const nome = (l.categoriaId && categorias.get(l.categoriaId)) || l.categoria || "Sem categoria";
    despesasPorCategoria.set(nome, (despesasPorCategoria.get(nome) ?? 0) + l.valor);
  }
  const entradas = soma(baixadosNoMes.filter((l) => l.tipo === "RECEBER"), valorRealizado);
  const saidas = soma(baixadosNoMes.filter((l) => l.tipo === "PAGAR"), valorRealizado);
  return {
    competencia,
    receber: lado("RECEBER"),
    pagar: lado("PAGAR"),
    caixaDoMes: { entradas, saidas, resultado: arredondar(entradas - saidas) },
    // Tudo o que está vencido e não foi baixado, de qualquer mês.
    vencidos: {
      receber: soma(vencidos.filter((l) => l.tipo === "RECEBER")),
      receberQtd: vencidos.filter((l) => l.tipo === "RECEBER").length,
      pagar: soma(vencidos.filter((l) => l.tipo === "PAGAR")),
      pagarQtd: vencidos.filter((l) => l.tipo === "PAGAR").length,
    },
    contas,
    saldoTotal: arredondar(contas.reduce((s, c) => s + c.saldo, 0) + semConta),
    saldoSemConta: semConta,
    proximos: proximos.map((l) => ({
      id: l.id,
      tipo: l.tipo,
      descricao: l.descricao,
      valor: l.valor,
      vencimento: paraDia(l.vencimento),
      cliente: l.cliente,
      fornecedor: l.fornecedor,
    })),
    despesasPorCategoria: [...despesasPorCategoria.entries()]
      .map(([nome, valor]) => ({ nome, valor: arredondar(valor) }))
      .sort((a, b) => b.valor - a.valor),
  };
}

function diaMais(dia: string, n: number): string {
  return new Date(Date.parse(`${dia}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Fluxo de caixa entre `de` e `ate`: realizado (baixas) e previsto (em aberto
 * a partir de hoje). Vencidos não baixados ficam fora da projeção e voltam à
 * parte, para não inflar o saldo previsto.
 */
export async function fluxoDeCaixa(de: string, ate: string, agrupar: "dia" | "mes") {
  const hojeDia = hoje();
  const chave = (dia: string) => (agrupar === "mes" ? dia.slice(0, 7) : dia);
  const [realizados, previstos, vencidos, contas, semConta] = await Promise.all([
    prisma.lancamentoFinanceiro.findMany({ where: { canceladoEm: null, liquidadoEm: { gte: inicioDoDia(de), lte: fimDoDia(ate) } } }),
    prisma.lancamentoFinanceiro.findMany({
      where: {
        canceladoEm: null,
        liquidadoEm: null,
        vencimento: { gte: inicioDoDia(de > hojeDia ? de : hojeDia), lte: fimDoDia(ate) },
      },
    }),
    prisma.lancamentoFinanceiro.findMany({ where: { canceladoEm: null, liquidadoEm: null, vencimento: { lt: inicioDoDia(hojeDia) } } }),
    saldosDasContas(diaMais(de, -1)),
    saldoSemConta(diaMais(de, -1)),
  ]);
  const periodos = new Map<string, { entradasRealizadas: number; saidasRealizadas: number; entradasPrevistas: number; saidasPrevistas: number }>();
  const vazio = () => ({ entradasRealizadas: 0, saidasRealizadas: 0, entradasPrevistas: 0, saidasPrevistas: 0 });
  // Todos os períodos do intervalo aparecem, mesmo sem movimento.
  if (agrupar === "mes") {
    for (let c = de.slice(0, 7); c <= ate.slice(0, 7); c = somarMesesCompetencia(c, 1)) periodos.set(c, vazio());
  } else {
    for (let d = de; d <= ate; d = diaMais(d, 1)) periodos.set(d, vazio());
  }
  for (const l of realizados) {
    const p = periodos.get(chave(paraDia(l.liquidadoEm!)));
    if (!p) continue;
    if (l.tipo === "RECEBER") p.entradasRealizadas += valorRealizado(l);
    else p.saidasRealizadas += valorRealizado(l);
  }
  for (const l of previstos) {
    const p = periodos.get(chave(paraDia(l.vencimento)));
    if (!p) continue;
    if (l.tipo === "RECEBER") p.entradasPrevistas += l.valor;
    else p.saidasPrevistas += l.valor;
  }
  const saldoInicial = arredondar(contas.reduce((s, c) => s + c.saldo, 0) + semConta);
  let saldo = saldoInicial;
  const linhas = [...periodos.entries()].map(([periodo, p]) => {
    saldo += p.entradasRealizadas + p.entradasPrevistas - p.saidasRealizadas - p.saidasPrevistas;
    return {
      periodo,
      entradasRealizadas: arredondar(p.entradasRealizadas),
      saidasRealizadas: arredondar(p.saidasRealizadas),
      entradasPrevistas: arredondar(p.entradasPrevistas),
      saidasPrevistas: arredondar(p.saidasPrevistas),
      saldo: arredondar(saldo),
    };
  });
  return {
    de,
    ate,
    agrupar,
    saldoInicial,
    linhas,
    vencidosForaDaProjecao: {
      receber: soma(vencidos.filter((l) => l.tipo === "RECEBER")),
      pagar: soma(vencidos.filter((l) => l.tipo === "PAGAR")),
    },
  };
}

/**
 * DRE do ano, mês a mês. Regime de competência: pela competência do
 * lançamento, valor previsto. Regime de caixa: pela data da baixa, valor pago.
 */
export async function dre(ano: number, regime: "competencia" | "caixa") {
  const meses = Array.from({ length: 12 }, (_, i) => `${ano}-${String(i + 1).padStart(2, "0")}`);
  const ls =
    regime === "caixa"
      ? await prisma.lancamentoFinanceiro.findMany({
          where: { canceladoEm: null, liquidadoEm: { gte: inicioDoDia(`${ano}-01-01`), lte: fimDoDia(`${ano}-12-31`) } },
          include: { categoriaFinanceira: true },
        })
      : await prisma.lancamentoFinanceiro.findMany({
          where: {
            canceladoEm: null,
            OR: [
              { competencia: { startsWith: `${ano}-` } },
              { competencia: null, vencimento: { gte: inicioDoDia(`${ano}-01-01`), lte: fimDoDia(`${ano}-12-31`) } },
            ],
          },
          include: { categoriaFinanceira: true },
        });

  type Linha = { chave: string; rotulo: string; valores: number[]; total: number };
  const grupos = new Map<string, number[]>();
  const categoriasPorGrupo = new Map<string, Map<string, number[]>>();
  for (const l of ls) {
    const mes = regime === "caixa" ? competenciaDe(l.liquidadoEm!) : competenciaDoLancamento(l);
    const i = meses.indexOf(mes);
    if (i < 0) continue;
    const grupo: string = l.categoriaFinanceira && ehGrupoDre(l.categoriaFinanceira.grupoDre)
      ? l.categoriaFinanceira.grupoDre
      : l.tipo === "RECEBER"
        ? "SEM_CATEGORIA_RECEITA"
        : "SEM_CATEGORIA_DESPESA";
    const valor = regime === "caixa" ? valorRealizado(l) : l.valor;
    const g = grupos.get(grupo) ?? Array(12).fill(0);
    g[i] += valor;
    grupos.set(grupo, g);
    const nomeCat = l.categoriaFinanceira?.nome ?? l.categoria ?? "Sem categoria";
    const mapa = categoriasPorGrupo.get(grupo) ?? new Map<string, number[]>();
    const c = mapa.get(nomeCat) ?? Array(12).fill(0);
    c[i] += valor;
    mapa.set(nomeCat, c);
    categoriasPorGrupo.set(grupo, mapa);
  }
  const g = (k: string) => grupos.get(k) ?? Array(12).fill(0);
  const comb = (...partes: [number, string][]) => meses.map((_, i) => partes.reduce((s, [sinal, k]) => s + sinal * g(k)[i]!, 0));
  const linha = (chave: string, rotulo: string, valores: number[]): Linha => {
    const v = valores.map(arredondar);
    return { chave, rotulo, valores: v, total: arredondar(v.reduce((s, x) => s + x, 0)) };
  };
  const detalhes = (grupo: string) =>
    [...(categoriasPorGrupo.get(grupo)?.entries() ?? [])].map(([nome, v]) => linha(`${grupo}:${nome}`, nome, v)).sort((a, b) => b.total - a.total);
  const grupoLinha = (k: GrupoDre | "SEM_CATEGORIA_RECEITA" | "SEM_CATEGORIA_DESPESA") => ({
    ...linha(
      k,
      k === "SEM_CATEGORIA_RECEITA" ? "Receitas sem categoria" : k === "SEM_CATEGORIA_DESPESA" ? "Despesas sem categoria" : GRUPOS_DRE[k].rotulo,
      g(k)
    ),
    categorias: detalhes(k),
  });

  const receitaBruta = comb([1, "RECEITA_SERVICOS"], [1, "SEM_CATEGORIA_RECEITA"]);
  const receitaLiquida = meses.map((_, i) => receitaBruta[i]! - g("IMPOSTOS")[i]!);
  const operacional = meses.map(
    (_, i) => receitaLiquida[i]! - g("PESSOAL")[i]! - g("ADMINISTRATIVAS")[i]! - g("COMERCIAIS")[i]! - g("SEM_CATEGORIA_DESPESA")[i]!
  );
  const liquido = meses.map((_, i) => operacional[i]! + g("OUTRAS_RECEITAS")[i]! - g("FINANCEIRAS")[i]!);
  const final = meses.map((_, i) => liquido[i]! - g("INVESTIMENTOS")[i]! - g("RETIRADAS")[i]!);

  return {
    ano,
    regime,
    meses,
    estrutura: [
      { ...grupoLinha("RECEITA_SERVICOS"), sinal: 1 },
      ...(grupos.has("SEM_CATEGORIA_RECEITA") ? [{ ...grupoLinha("SEM_CATEGORIA_RECEITA"), sinal: 1 }] : []),
      { ...linha("RECEITA_BRUTA", "Receita bruta", receitaBruta), destaque: true },
      { ...grupoLinha("IMPOSTOS"), sinal: -1 },
      { ...linha("RECEITA_LIQUIDA", "Receita líquida", receitaLiquida), destaque: true },
      { ...grupoLinha("PESSOAL"), sinal: -1 },
      { ...grupoLinha("ADMINISTRATIVAS"), sinal: -1 },
      { ...grupoLinha("COMERCIAIS"), sinal: -1 },
      ...(grupos.has("SEM_CATEGORIA_DESPESA") ? [{ ...grupoLinha("SEM_CATEGORIA_DESPESA"), sinal: -1 }] : []),
      { ...linha("RESULTADO_OPERACIONAL", "Resultado operacional", operacional), destaque: true },
      { ...grupoLinha("OUTRAS_RECEITAS"), sinal: 1 },
      { ...grupoLinha("FINANCEIRAS"), sinal: -1 },
      { ...linha("RESULTADO_LIQUIDO", "Resultado líquido", liquido), destaque: true },
      { ...grupoLinha("INVESTIMENTOS"), sinal: -1 },
      { ...grupoLinha("RETIRADAS"), sinal: -1 },
      { ...linha("RESULTADO_FINAL", "Resultado após investimentos e retiradas", final), destaque: true },
    ].map((l) => ({ sinal: 0, categorias: [], ...l, destaque: "destaque" in l && l.destaque === true })),
  };
}

/** Clientes com cobrança vencida e não paga, do maior valor para o menor. */
export async function inadimplencia() {
  const hojeDia = hoje();
  const ls = await prisma.lancamentoFinanceiro.findMany({
    where: { tipo: "RECEBER", canceladoEm: null, liquidadoEm: null, vencimento: { lt: inicioDoDia(hojeDia) } },
    include: { cliente: { select: { id: true, razaoSocial: true, nomeFantasia: true, codigo: true, cnpj: true } } },
    orderBy: { vencimento: "asc" },
  });
  const dias = (l: LancamentoFinanceiro) => Math.round((Date.parse(`${hojeDia}T12:00:00Z`) - Date.parse(`${paraDia(l.vencimento)}T12:00:00Z`)) / 86_400_000);
  const faixas = { ate30: 0, de31a60: 0, de61a90: 0, acima90: 0 };
  const grupos = new Map<string, { cliente: (typeof ls)[number]["cliente"]; nome: string; lancamentos: typeof ls }>();
  for (const l of ls) {
    const d = dias(l);
    if (d <= 30) faixas.ate30 += l.valor;
    else if (d <= 60) faixas.de31a60 += l.valor;
    else if (d <= 90) faixas.de61a90 += l.valor;
    else faixas.acima90 += l.valor;
    const k = l.clienteId ?? `sem:${l.fornecedor ?? "Sem cliente"}`;
    const g = grupos.get(k) ?? { cliente: l.cliente, nome: l.cliente ? l.cliente.nomeFantasia || l.cliente.razaoSocial : (l.fornecedor ?? "Sem cliente"), lancamentos: [] };
    g.lancamentos.push(l);
    grupos.set(k, g);
  }
  const devedores = [...grupos.values()]
    .map((g) => ({
      cliente: g.cliente,
      nome: g.nome,
      quantidade: g.lancamentos.length,
      total: soma(g.lancamentos),
      maisAntigo: paraDia(g.lancamentos[0]!.vencimento),
      diasAtraso: dias(g.lancamentos[0]!),
      lancamentos: g.lancamentos.map((l) => ({ id: l.id, descricao: l.descricao, valor: l.valor, vencimento: paraDia(l.vencimento), diasAtraso: dias(l) })),
    }))
    .sort((a, b) => b.total - a.total);
  return {
    total: soma(ls),
    quantidade: ls.length,
    clientes: devedores.length,
    faixas: Object.fromEntries(Object.entries(faixas).map(([k, v]) => [k, arredondar(v)])),
    devedores,
  };
}

export { ultimoDiaDoMes };
