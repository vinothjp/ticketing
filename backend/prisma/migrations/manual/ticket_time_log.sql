-- Log time card on an estimate-charged ticket (client request): entries logged
-- as often as needed, a record only. Idempotent.
ALTER TABLE "TicketWorklog" ADD COLUMN IF NOT EXISTS "timeLog" BOOLEAN NOT NULL DEFAULT false;
