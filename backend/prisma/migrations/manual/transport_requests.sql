-- TR Review (client request): Transport Requests on ticket tasks and Change
-- Request implementation tasks, SAP S/4HANA products only. Idempotent.

ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "trRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ChangeRequestTask" ADD COLUMN IF NOT EXISTS "trRequired" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "TransportRequest" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ticketTaskId" TEXT,
    "crTaskId" TEXT,
    "trNumber" TEXT NOT NULL,
    "trType" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DEV',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TransportRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TransportRequestEvent" (
    "id" TEXT NOT NULL,
    "transportId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "remarks" TEXT,
    "actorUserId" TEXT,
    "actorName" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TransportRequestEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TransportRequest_ticketTaskId_idx" ON "TransportRequest"("ticketTaskId");
CREATE INDEX IF NOT EXISTS "TransportRequest_crTaskId_idx" ON "TransportRequest"("crTaskId");
CREATE UNIQUE INDEX IF NOT EXISTS "TransportRequest_clientId_trNumber_key" ON "TransportRequest"("clientId", "trNumber");
CREATE INDEX IF NOT EXISTS "TransportRequestEvent_transportId_idx" ON "TransportRequestEvent"("transportId");

ALTER TABLE "TransportRequest" DROP CONSTRAINT IF EXISTS "TransportRequest_ticketTaskId_fkey";
ALTER TABLE "TransportRequest" ADD CONSTRAINT "TransportRequest_ticketTaskId_fkey"
  FOREIGN KEY ("ticketTaskId") REFERENCES "TicketTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TransportRequest" DROP CONSTRAINT IF EXISTS "TransportRequest_crTaskId_fkey";
ALTER TABLE "TransportRequest" ADD CONSTRAINT "TransportRequest_crTaskId_fkey"
  FOREIGN KEY ("crTaskId") REFERENCES "ChangeRequestTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TransportRequestEvent" DROP CONSTRAINT IF EXISTS "TransportRequestEvent_transportId_fkey";
ALTER TABLE "TransportRequestEvent" ADD CONSTRAINT "TransportRequestEvent_transportId_fkey"
  FOREIGN KEY ("transportId") REFERENCES "TransportRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Customer approval before PRD (client request): per client product, default on.
ALTER TABLE "CustomerCompanyProduct" ADD COLUMN IF NOT EXISTS "trPrdApproval" BOOLEAN NOT NULL DEFAULT true;

-- The Basis consultant assigned to a TR (client request); null = the starred Basis lead.
ALTER TABLE "TransportRequest" ADD COLUMN IF NOT EXISTS "basisUserId" TEXT;
