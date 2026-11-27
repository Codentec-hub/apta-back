// Campanha de reativação: leads antigos (planilha do comercial) recebem uma
// primeira mensagem conforme o grupo em que estavam e o assistente sabe da
// condição especial. Os textos aceitam {primeiroNome}, {nome}, {escritorio},
// {indicador}, {condicao} e {validade}.
import type { CampanhaLead, Lead } from "@prisma/client";
import { dataCurta } from "./tempo.js";

export const SEGMENTOS = {
  negociando: "Já estava negociando",
  preco: "Achou caro antes",
  trocar_contabilidade: "Trocar contabilidade",
  abrir_empresa: "Abrir empresa",
  outros: "Outros serviços",
} as const;

export type Segmento = keyof typeof SEGMENTOS;

export const ehSegmento = (valor: unknown): valor is Segmento => typeof valor === "string" && valor in SEGMENTOS;

/** Ordem de envio: quem estava mais perto de fechar vai primeiro. */
export const PRIORIDADE_SEGMENTO: Segmento[] = ["negociando", "preco", "trocar_contabilidade", "abrir_empresa", "outros"];

export const MENSAGENS_CAMPANHA_PADRAO: Record<Segmento, string> = {
  negociando:
    "Oi, {primeiroNome}! Aqui é da {escritorio}. A gente chegou a conversar sobre a sua contabilidade, mas acabou ficando parado. Ainda faz sentido pra você? Se sim, consigo uma condição especial: {condicao}, válida até {validade}.",
  preco:
    "Oi, {primeiroNome}! Aqui é da {escritorio}. Da outra vez que conversamos, o valor acabou não encaixando, e eu entendo. Por isso quis te avisar antes: estamos com uma condição só para quem já tinha falado com a gente: {condicao}, até {validade}. Quer que eu te explique?",
  trocar_contabilidade:
    "Oi, {primeiroNome}! Tudo bem? Aqui é da {escritorio}. Há um tempo você preencheu nosso formulário porque pensava em trocar de contabilidade. Conseguiu resolver? Se ainda estiver avaliando, liberamos uma condição exclusiva: {condicao}, válida até {validade}.",
  abrir_empresa:
    "Oi, {primeiroNome}! Tudo bem? Aqui é da {escritorio}. Você falou com a gente há um tempo sobre abrir sua empresa. Como está esse plano? Se ainda estiver nos seus planos, separamos uma condição especial: {condicao}, válida até {validade}.",
  outros:
    "Oi, {primeiroNome}! Tudo bem? Aqui é da {escritorio}. Há um tempo você pediu contato sobre a contabilidade da sua empresa. Ainda posso te ajudar? Liberamos uma condição especial para quem já tinha falado com a gente: {condicao}, válida até {validade}.",
};

/** Textos gravados na campanha (só os grupos conhecidos e não vazios). */
export function mensagensDaCampanha(campanha: Pick<CampanhaLead, "mensagens">): Partial<Record<Segmento, string>> {
  const bruto = campanha.mensagens;
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return {};
  const saida: Partial<Record<Segmento, string>> = {};
  for (const [k, v] of Object.entries(bruto)) if (ehSegmento(k) && typeof v === "string" && v.trim()) saida[k] = v.trim();
  return saida;
}

/** Valores de {condicao} e {validade} (com textos neutros quando faltam). */
export function valoresDaCampanha(campanha: Pick<CampanhaLead, "condicao" | "validaAte">): { condicao: string; validade: string } {
  return {
    condicao: campanha.condicao?.trim() || "uma condição especial",
    validade: campanha.validaAte ? dataCurta(campanha.validaAte) : "os próximos dias",
  };
}

/** Texto da 1ª mensagem do lead nesta campanha (ainda com os {campos}). */
export function textoInicialDaCampanha(campanha: CampanhaLead, segmento: string | null): string {
  const seg: Segmento = ehSegmento(segmento) ? segmento : "outros";
  return mensagensDaCampanha(campanha)[seg] ?? MENSAGENS_CAMPANHA_PADRAO[seg];
}

/** Linhas que entram no contexto do assistente em conversas da campanha. */
export function contextoDaCampanha(campanha: CampanhaLead, lead: Pick<Lead, "segmento">): string[] {
  const { condicao, validade } = valoresDaCampanha(campanha);
  const grupo = ehSegmento(lead.segmento) ? SEGMENTOS[lead.segmento] : null;
  return [
    `CAMPANHA: "${campanha.nome}" — reativação de quem já falou com a Apta antes e não fechou${grupo ? ` (grupo: ${grupo})` : ""}. Lembre com naturalidade que ele já tinha nos procurado; não trate como primeiro contato.`,
    campanha.condicao
      ? `CONDIÇÃO ESPECIAL DA CAMPANHA (pode citar, exatamente assim, sem inventar outros valores): ${condicao}, válida até ${validade}.`
      : "",
    campanha.instrucoes?.trim() ? `ORIENTAÇÃO DA CAMPANHA: ${campanha.instrucoes.trim()}` : "",
  ].filter(Boolean);
}
