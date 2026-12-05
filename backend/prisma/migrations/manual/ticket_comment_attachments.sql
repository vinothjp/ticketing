-- Files on ticket / task comments (client request). Idempotent.
ALTER TABLE "TicketComment" ADD COLUMN IF NOT EXISTS "attachments" JSONB NOT NULL DEFAULT '[]';
