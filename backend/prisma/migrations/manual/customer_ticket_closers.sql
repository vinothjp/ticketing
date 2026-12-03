-- Who may finish a client's tickets (Resolved / Rejected / Duplicate / Closed).
-- Empty = not configured: anyone who may work the ticket can, as before.
-- Idempotent: safe to re-run on every container start.
ALTER TABLE "CustomerCompany" ADD COLUMN IF NOT EXISTS "ticketClosers" TEXT[] DEFAULT ARRAY[]::TEXT[];
