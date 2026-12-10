-- CreateTable
CREATE TABLE "CustomerMail" (
    "id" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "lang" TEXT NOT NULL DEFAULT 'ro',
    "subject" TEXT NOT NULL,
    "heading" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "ctaLabel" TEXT,
    "ctaUrl" TEXT,
    "imageData" BYTEA,
    "imageMime" TEXT,
    "imageSize" INTEGER,
    "imageChecksum" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "sendAt" TIMESTAMP(3),
    "queuedAt" TIMESTAMP(3),
    "queuedById" TEXT,
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerMail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerMail_status_createdAt_idx" ON "CustomerMail"("status", "createdAt");

