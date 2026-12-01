-- Technical Assistance Categories (client request). Idempotent — re-runs on every
-- production container start.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "techAssistanceEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "techCategories" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "ProductTechConsultant" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductTechConsultant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProductTechConsultant_productId_category_userId_key"
  ON "ProductTechConsultant"("productId", "category", "userId");

CREATE TABLE IF NOT EXISTS "CustomerTechConsultant" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "customerCompanyId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerTechConsultant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CustomerTechConsultant_customerCompanyId_productId_category_key"
  ON "CustomerTechConsultant"("customerCompanyId", "productId", "category", "userId");

CREATE TABLE IF NOT EXISTS "TicketTechAssistance" (
  "id" TEXT NOT NULL,
  "ticketId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "consultantUserId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "requestedById" TEXT,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedById" TEXT,
  "completedAt" TIMESTAMP(3),
  "reopenCount" INTEGER NOT NULL DEFAULT 0,
  "reopenNote" TEXT,
  CONSTRAINT "TicketTechAssistance_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TicketTechAssistance_ticketId_category_key"
  ON "TicketTechAssistance"("ticketId", "category");
CREATE INDEX IF NOT EXISTS "TicketTechAssistance_consultantUserId_idx"
  ON "TicketTechAssistance"("consultantUserId");

ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "techAssistanceId" TEXT;
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "followsTaskId" TEXT;
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "outcomeNote" TEXT;
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "reviewedByName" TEXT;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProductTechConsultant_productId_fkey') THEN
    ALTER TABLE "ProductTechConsultant" ADD CONSTRAINT "ProductTechConsultant_productId_fkey"
      FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerTechConsultant_customerCompanyId_fkey') THEN
    ALTER TABLE "CustomerTechConsultant" ADD CONSTRAINT "CustomerTechConsultant_customerCompanyId_fkey"
      FOREIGN KEY ("customerCompanyId") REFERENCES "CustomerCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TicketTechAssistance_ticketId_fkey') THEN
    ALTER TABLE "TicketTechAssistance" ADD CONSTRAINT "TicketTechAssistance_ticketId_fkey"
      FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TicketTask_techAssistanceId_fkey') THEN
    ALTER TABLE "TicketTask" ADD CONSTRAINT "TicketTask_techAssistanceId_fkey"
      FOREIGN KEY ("techAssistanceId") REFERENCES "TicketTechAssistance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
