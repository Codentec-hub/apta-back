-- AlterTable
ALTER TABLE "clientes" ADD COLUMN     "honorario_dia_vencimento" INTEGER;

-- AlterTable
ALTER TABLE "lancamentos_financeiros" ADD COLUMN     "categoria_id" TEXT,
ADD COLUMN     "chave_honorario" TEXT,
ADD COLUMN     "competencia" TEXT,
ADD COLUMN     "conta_id" TEXT,
ADD COLUMN     "documento" TEXT,
ADD COLUMN     "forma_pagamento" TEXT,
ADD COLUMN     "fornecedor" TEXT,
ADD COLUMN     "grupo_id" TEXT,
ADD COLUMN     "motivo_cancelamento" TEXT,
ADD COLUMN     "observacoes" TEXT,
ADD COLUMN     "origem" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "parcela" INTEGER,
ADD COLUMN     "total_parcelas" INTEGER,
ADD COLUMN     "cancelado_em" TIMESTAMP(3),
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "valor_pago" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "categorias_financeiras" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" "TipoLancamento" NOT NULL,
    "grupo_dre" TEXT NOT NULL,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categorias_financeiras_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contas_financeiras" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'banco',
    "saldo_inicial" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "saldo_inicial_em" DATE,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contas_financeiras_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "configuracao_financeiro" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "gerar_honorarios_auto" BOOLEAN NOT NULL DEFAULT false,
    "dia_geracao" INTEGER NOT NULL DEFAULT 1,
    "dia_vencimento_padrao" INTEGER NOT NULL DEFAULT 10,
    "descricao_honorario" TEXT NOT NULL DEFAULT 'Honorários contábeis {competencia}',
    "categoria_honorario_id" TEXT,
    "conta_padrao_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "configuracao_financeiro_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "categorias_financeiras_tipo_nome_key" ON "categorias_financeiras"("tipo", "nome");

-- CreateIndex
CREATE UNIQUE INDEX "contas_financeiras_nome_key" ON "contas_financeiras"("nome");

-- CreateIndex
CREATE UNIQUE INDEX "lancamentos_financeiros_chave_honorario_key" ON "lancamentos_financeiros"("chave_honorario");

-- CreateIndex
CREATE INDEX "lancamentos_financeiros_tipo_vencimento_idx" ON "lancamentos_financeiros"("tipo", "vencimento");

-- CreateIndex
CREATE INDEX "lancamentos_financeiros_competencia_idx" ON "lancamentos_financeiros"("competencia");

-- CreateIndex
CREATE INDEX "lancamentos_financeiros_cliente_id_idx" ON "lancamentos_financeiros"("cliente_id");

-- CreateIndex
CREATE INDEX "lancamentos_financeiros_grupo_id_idx" ON "lancamentos_financeiros"("grupo_id");

-- AddForeignKey
ALTER TABLE "lancamentos_financeiros" ADD CONSTRAINT "lancamentos_financeiros_categoria_id_fkey" FOREIGN KEY ("categoria_id") REFERENCES "categorias_financeiras"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lancamentos_financeiros" ADD CONSTRAINT "lancamentos_financeiros_conta_id_fkey" FOREIGN KEY ("conta_id") REFERENCES "contas_financeiras"("id") ON DELETE SET NULL ON UPDATE CASCADE;
