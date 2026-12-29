-- Module change requests (client request, 2026-12-29): anyone but an Admin, the
-- project manager or the account manager asks to move a ticket to another
-- module, and the account manager / project manager decides. Idempotent.
CREATE TABLE IF NOT EXISTS "TicketModuleChangeRequest" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "fromModuleId" TEXT,
    "fromModuleName" TEXT,
    "toModuleId" TEXT NOT NULL,
    "toModuleName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedByName" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    CONSTRAINT "TicketModuleChangeRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TicketModuleChangeRequest_ticketId_status_idx" ON "TicketModuleChangeRequest"("ticketId", "status");
CREATE INDEX IF NOT EXISTS "TicketModuleChangeRequest_clientId_status_idx" ON "TicketModuleChangeRequest"("clientId", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TicketModuleChangeRequest_ticketId_fkey') THEN
    ALTER TABLE "TicketModuleChangeRequest" ADD CONSTRAINT "TicketModuleChangeRequest_ticketId_fkey"
      FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
