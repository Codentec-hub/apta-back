import "dotenv/config";
import cors from "cors";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import { healthRouter } from "./routes/health.js";
import { clientesRouter } from "./routes/clientes.js";
import { authRouter } from "./routes/auth.js";
import { usuariosRouter } from "./routes/usuarios.js";
import { setoresRouter } from "./routes/setores.js";
import { obrigacoesRouter } from "./routes/obrigacoes.js";
import { tiposObrigacaoRouter } from "./routes/tipos-obrigacao.js";
import { cadastroObrigacoesRouter } from "./routes/cadastro-obrigacoes.js";
import { agendarGeracaoAutomatica } from "./obrigacoes/gerar-entregas.js";
import { demandasRouter } from "./routes/demandas.js";
import { atendimentosRouter } from "./routes/atendimentos.js";
import { financeiroRouter } from "./routes/financeiro.js";
import { feriadosRouter } from "./routes/feriados.js";
import { indicadoresRouter } from "./routes/indicadores.js";
import { documentosEntregaRouter, entregaPublicaRouter } from "./routes/documentos-entrega.js";
import { configuracaoEnvioRouter } from "./routes/configuracao-envio.js";
import { configuracoesIntegracaoRouter } from "./routes/configuracoes-integracao.js";
import { configuracoesSiegRouter } from "./routes/configuracoes-sieg.js";
import { siegOauthRouter } from "./routes/sieg-oauth.js";
import { siegDadosRouter } from "./routes/sieg-dados.js";
import { auditoriaRouter } from "./routes/auditoria.js";
import { painelRouter } from "./routes/painel.js";
import { notificacoesRouter } from "./routes/notificacoes.js";
import { agendarNotificacoes } from "./notificacoes/rotina.js";
import { configuracaoEscritorioRouter } from "./routes/configuracao-escritorio.js";
import { carregarEscritorio } from "./escritorio.js";
import { agendarLimpezaAuditoria } from "./auditoria/registrar.js";
import { prismaBase } from "./prisma.js";
import { agendarSieg } from "./sieg/agendamento.js";
import { agendarSaudeFiscal } from "./saude-fiscal/agendamento.js";
import { agendarPreenchimentoClientes } from "./clientes/completar.js";
import { saudeFiscalPublicoRouter, saudeFiscalRouter } from "./routes/saude-fiscal.js";
import { agendarAlertasNaoLida } from "./obrigacoes/alerta-nao-lida.js";
import { agendarHonorarios } from "./financeiro/honorarios.js";
import { conversasRouter } from "./routes/conversas.js";
import { agentesRouter } from "./routes/agentes.js";
import { eventosRouter } from "./eventos.js";
import { consultaCnpjRouter } from "./routes/consulta-cnpj.js";
import { whatsappWebhookRouter } from "./routes/whatsapp-webhook.js";
import { leadsRouter } from "./routes/leads.js";
import { agendaRouter } from "./routes/agenda.js";
import { configuracaoLeadsRouter } from "./routes/configuracao-leads.js";
import { leadsImportacaoRouter } from "./routes/leads-importacao.js";
import { agendarDisparoLeads } from "./leads/disparo.js";

const app = express();
// Atrás do proxy do EasyPanel: req.ip passa a ser o IP real do usuário.
app.set("trust proxy", 1);

// Expõe o nome do arquivo nos downloads (XML/DANFE/relatórios da SIEG).
app.use(cors({ exposedHeaders: ["Content-Disposition"] }));
// Planilha de leads (centenas de linhas) passa do limite padrão de 100 KB.
app.use("/importacoes-leads", express.json({ limit: "5mb" }));
app.use(express.json());

app.use(healthRouter);
// Link público do protocolo de entrega (sem login) — antes dos routers que
// exigem autenticação para tudo que passa por eles.
app.use(entregaPublicaRouter);
// Link público do relatório de saúde fiscal (sem login).
app.use(saudeFiscalPublicoRouter);
// Webhook da Evolution API (sem login) — validado pelo token no caminho.
app.use(whatsappWebhookRouter);
// Onboarding OAuth do SIEG: /autorizar exige login (middleware próprio),
// /callback é público — o navegador chega aqui direto do SIEG.
// Log temporário (Fase B, diagnóstico): confirma se o SIEG está batendo em
// /sieg/oauth/callback de fato, com qual método -- remover depois que a
// Task 4 for validada de ponta a ponta.
app.use("/sieg", (req, _res, next) => {
  console.log(`[sieg] ${req.method} ${req.originalUrl}`);
  next();
});
app.use(siegOauthRouter);
// Tempo real (SSE): autentica pelo token na URL.
app.use(eventosRouter);
app.use(authRouter);
app.use(auditoriaRouter);
app.use(configuracaoEscritorioRouter);
app.use(painelRouter);
app.use(notificacoesRouter);
app.use(usuariosRouter);
app.use(setoresRouter);
app.use(clientesRouter);
app.use(obrigacoesRouter);
app.use(tiposObrigacaoRouter);
app.use(cadastroObrigacoesRouter);
app.use(demandasRouter);
app.use(atendimentosRouter);
app.use(financeiroRouter);
app.use(feriadosRouter);
app.use(indicadoresRouter);
app.use(documentosEntregaRouter);
app.use(configuracaoEnvioRouter);
app.use(configuracoesIntegracaoRouter);
app.use(configuracoesSiegRouter);
app.use(siegDadosRouter);
app.use(saudeFiscalRouter);
app.use(conversasRouter);
app.use(agentesRouter);
app.use(consultaCnpjRouter);
app.use(leadsRouter);
app.use(agendaRouter);
app.use(configuracaoLeadsRouter);
app.use(leadsImportacaoRouter);

// Rede de segurança: qualquer erro não tratado numa rota cai aqui em vez de
// derrubar o processo (evita que um erro do Prisma, por exemplo, tire a API
// do ar inteira).
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ erro: "Erro interno no servidor" });
});

const port = Number(process.env.PORT ?? 3333);

app.listen(port, () => {
  console.log(`API do Sistema Apta rodando na porta ${port}`);
  agendarGeracaoAutomatica();
  agendarAlertasNaoLida();
  agendarHonorarios();
  agendarSieg();
  agendarLimpezaAuditoria(prismaBase);
  void carregarEscritorio();
  agendarNotificacoes();
  agendarDisparoLeads();
  agendarSaudeFiscal();
  agendarPreenchimentoClientes();
});
