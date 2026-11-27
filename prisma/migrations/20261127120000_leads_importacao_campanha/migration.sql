-- CreateTable
CREATE TABLE "campanhas_lead" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "condicao" TEXT,
    "valida_ate" TIMESTAMP(3),
    "mensagens" JSONB,
    "instrucoes" TEXT,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campanhas_lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "importacoes_lead" (
    "id" TEXT NOT NULL,
    "arquivo" TEXT NOT NULL,
    "total_linhas" INTEGER NOT NULL,
    "importados" INTEGER NOT NULL,
    "ignorados" INTEGER NOT NULL,
    "resumo" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertida_em" TIMESTAMP(3),
    "removidos" INTEGER,
    "mantidos" INTEGER,
    "importado_por_id" TEXT,
    "revertida_por_id" TEXT,
    "campanha_id" TEXT,

    CONSTRAINT "importacoes_lead_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "campanha_id" TEXT,
ADD COLUMN     "importacao_id" TEXT,
ADD COLUMN     "segmento" TEXT;

-- CreateIndex
CREATE INDEX "importacoes_lead_created_at_idx" ON "importacoes_lead"("created_at");

-- CreateIndex
CREATE INDEX "leads_importacao_id_idx" ON "leads"("importacao_id");

-- CreateIndex
CREATE INDEX "leads_campanha_id_idx" ON "leads"("campanha_id");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_importacao_id_fkey" FOREIGN KEY ("importacao_id") REFERENCES "importacoes_lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_campanha_id_fkey" FOREIGN KEY ("campanha_id") REFERENCES "campanhas_lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "importacoes_lead" ADD CONSTRAINT "importacoes_lead_importado_por_id_fkey" FOREIGN KEY ("importado_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "importacoes_lead" ADD CONSTRAINT "importacoes_lead_revertida_por_id_fkey" FOREIGN KEY ("revertida_por_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "importacoes_lead" ADD CONSTRAINT "importacoes_lead_campanha_id_fkey" FOREIGN KEY ("campanha_id") REFERENCES "campanhas_lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
