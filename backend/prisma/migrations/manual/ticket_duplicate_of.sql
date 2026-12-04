-- The original ticket a Duplicate points to (client request).
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "duplicateOfId" TEXT;
