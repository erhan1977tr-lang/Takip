-- Fabrikadan bedelsiz, müşteriye ücretli satır (4.3.1, karar 334)
-- AlterTable
ALTER TABLE "OfferLine" ADD COLUMN "factoryFree" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LoadingConfirmationItem" ADD COLUMN "factoryFree" BOOLEAN NOT NULL DEFAULT false;
