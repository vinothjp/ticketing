-- Resource planner (client request): the Organization's planner template and
-- each ticket task's planned slot + overrun. Idempotent.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "plannerDayStart" TEXT NOT NULL DEFAULT '10:00';
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "plannerDayEnd" TEXT NOT NULL DEFAULT '18:00';
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "plannerSlotMinutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "plannerBreaks" JSONB NOT NULL DEFAULT '[{"name":"Lunch","from":"13:00","to":"14:00"}]';
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "plannedStart" TIMESTAMP(3);
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "plannedEnd" TIMESTAMP(3);
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "overrunMinutes" INTEGER;
-- A task's planned length and its layout over breaks and days (round 2).
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "plannedMinutes" INTEGER;
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "plannedSegments" JSONB;
