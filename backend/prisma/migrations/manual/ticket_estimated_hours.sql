-- Ticket estimated hours (client request). Idempotent.
-- The estimate, once set, is what a ticket charges the client's support-hours
-- pool. Tickets that exist when this first runs keep charging their logged hours:
-- `chargeByEstimate` is added false for them, then defaults to true for new ones.
-- Must run BEFORE the backend restarts on the new schema, or `db push` adds the
-- column with the schema default (true) and every existing ticket switches over.
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "estimatedHours" DECIMAL(65,30);
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "estimatedAt" TIMESTAMP(3);
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "estimatedById" TEXT;
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "chargeByEstimate" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Ticket" ALTER COLUMN "chargeByEstimate" SET DEFAULT true;
