-- A technical task's resolution notes, separate from its description (client request).
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "resolutionNotes" TEXT;
-- Each reopen keeps the round's resolution notes, for the task window's round history.
ALTER TABLE "TicketTaskStatusEvent" ADD COLUMN IF NOT EXISTS "resolutionNotes" TEXT;
