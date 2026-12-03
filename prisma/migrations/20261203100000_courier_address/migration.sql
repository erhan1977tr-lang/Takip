-- Kurye teslim adresi (4.6.4): "Kurye ile gönderim" seçiliyse müşterinin girdiği adres. Yalnızca EKLER (boş sütun);
-- mevcut siparişlere ve verilere dokunulmaz.

-- AlterTable
ALTER TABLE "ProfileOrder" ADD COLUMN "courierAddress" TEXT;
