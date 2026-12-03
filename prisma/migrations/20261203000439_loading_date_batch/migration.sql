-- Toplu yükleme tarihi değişikliği (4.6.0, karar 344): işlem geçmişi + tekrar engeli + geri alma kaydı. Elle yazıldı
-- (tabloyu ve değişmezlik tetikleyicisini aynı adımda kurmak için); tablo Prisma'nın üreteceği biçimdedir, tetikleyici
-- şema farkına girmez. Yalnızca EKLER: mevcut tablolara ve verilere dokunulmaz.

-- CreateTable
CREATE TABLE "LoadingDateBatch" (
    "id" TEXT NOT NULL,
    "formKey" TEXT NOT NULL,
    "fromDay" DATE NOT NULL,
    "toDay" DATE NOT NULL,
    "scope" TEXT NOT NULL,
    "reason" TEXT,
    "notify" BOOLEAN NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orders" JSONB NOT NULL,
    "orderCount" INTEGER NOT NULL,
    "customerCount" INTEGER NOT NULL,
    "undoOfId" TEXT,

    CONSTRAINT "LoadingDateBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LoadingDateBatch_formKey_key" ON "LoadingDateBatch"("formKey");

-- CreateIndex
CREATE UNIQUE INDEX "LoadingDateBatch_undoOfId_key" ON "LoadingDateBatch"("undoOfId");

-- CreateIndex
CREATE INDEX "LoadingDateBatch_createdAt_idx" ON "LoadingDateBatch"("createdAt");

-- CreateIndex
CREATE INDEX "LoadingDateBatch_fromDay_idx" ON "LoadingDateBatch"("fromDay");

-- CreateIndex
CREATE INDEX "LoadingDateBatch_toDay_idx" ON "LoadingDateBatch"("toDay");

-- AddForeignKey
ALTER TABLE "LoadingDateBatch" ADD CONSTRAINT "LoadingDateBatch_undoOfId_fkey" FOREIGN KEY ("undoOfId") REFERENCES "LoadingDateBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Kayıtlar değişmez ve silinmez: geri alma yeni bir kayıttır (undoOfId). Bakım (test sıfırlama) takip.audit_maintenance ile.
CREATE OR REPLACE FUNCTION takip_loading_date_batch_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('takip.audit_maintenance', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is immutable: % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "LoadingDateBatch_guard" ON "LoadingDateBatch";
CREATE TRIGGER "LoadingDateBatch_guard"
  BEFORE UPDATE OR DELETE ON "LoadingDateBatch"
  FOR EACH ROW EXECUTE FUNCTION takip_loading_date_batch_guard();
