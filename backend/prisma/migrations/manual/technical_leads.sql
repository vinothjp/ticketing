-- Technical leads per product line (Organization screen) and the
-- "Technical assistance" flag on ticket tasks. Idempotent: re-runs on every
-- container start. Additions only — no existing row is changed.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "technicalLeadB1Id" TEXT;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "technicalLeadS4PrivateId" TEXT;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "technicalLeadS4PublicId" TEXT;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "technicalLeadS4OnPremId" TEXT;
-- 1 = the original twelve ticket events. The service seeds later events once
-- per tenant and raises this, so it must start at 1 for every existing tenant.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "notificationRulesVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "technicalAssistance" BOOLEAN NOT NULL DEFAULT false;
