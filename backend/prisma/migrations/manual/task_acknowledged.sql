-- Task acknowledgement (client request): the ticket's agent, functional lead or an
-- Admin acknowledges finished tasks; a ticket resolves only once every task is
-- acknowledged. Existing tasks start unacknowledged.
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "acknowledgedAt" TIMESTAMP(3);
ALTER TABLE "TicketTask" ADD COLUMN IF NOT EXISTS "acknowledgedById" TEXT;
