-- SSP Closed Tickets (client request): tickets closed in the previous system,
-- kept read-only on a screen of their own and loaded through its import.
-- Idempotent — re-runs on every container start.

CREATE TABLE IF NOT EXISTS "SspTicket" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "ticketDate" DATE NOT NULL,
    "committedDate" DATE,
    "status" TEXT NOT NULL DEFAULT 'Closed',
    "customerName" TEXT NOT NULL,
    "customerCompanyId" TEXT,
    "employeeName" TEXT,
    "employeeUserId" TEXT,
    "productName" TEXT,
    "moduleNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SspTicket_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SspTicket_clientId_ticketDate_idx" ON "SspTicket"("clientId", "ticketDate");
CREATE INDEX IF NOT EXISTS "SspTicket_clientId_customerCompanyId_idx" ON "SspTicket"("clientId", "customerCompanyId");
CREATE INDEX IF NOT EXISTS "SspTicket_clientId_employeeUserId_idx" ON "SspTicket"("clientId", "employeeUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "SspTicket_clientId_ticketNumber_ticketDate_key" ON "SspTicket"("clientId", "ticketNumber", "ticketDate");
