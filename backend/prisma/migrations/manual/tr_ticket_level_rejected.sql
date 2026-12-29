-- Transport Requests (client request): a TR can be raised on the ticket itself,
-- not only on a task, and a customer refusal or a failed QA now ends a TR as
-- Rejected (final, like Cancelled) instead of sending it back to DEV.
-- Idempotent.
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "trRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TransportRequest" ADD COLUMN IF NOT EXISTS "ticketId" TEXT;
CREATE INDEX IF NOT EXISTS "TransportRequest_ticketId_idx" ON "TransportRequest"("ticketId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TransportRequest_ticketId_fkey') THEN
    ALTER TABLE "TransportRequest" ADD CONSTRAINT "TransportRequest_ticketId_fkey"
      FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
-- TRs sitting on the retired QA failed / Customer rejected (PRD) are Rejected now.
UPDATE "TransportRequest" SET "status" = 'REJECTED', "statusChangedAt" = NOW()
 WHERE "status" IN ('QA_FAILED', 'CUSTOMER_REJECTED');
