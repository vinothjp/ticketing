-- "Currently Not Feasible - Awaiting from SAP" (client request): a ticket waiting
-- on SAP. It behaves like On Hold (not the agent's load, never escalated) and
-- pauses the SLA clock; the move into it needs a note of what SAP owes, kept in
-- Ticket.awaitingSapNote. TicketsService keys the behaviour on the label.
-- Idempotent: re-running adds nothing and changes nothing.

-- 1. The note column.
ALTER TABLE "Ticket" ADD COLUMN IF NOT EXISTS "awaitingSapNote" TEXT;

-- 2. Every tenant that has a Ticket Status list gets the status, beside its
--    "Awaiting Vendor Update" (else after its first status), unless it already
--    has one by that label.
INSERT INTO "PicklistOption" (id, "clientId", "listKey", value, label, "sortOrder", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, p."clientId", 'ticketStatus',
       'Currently Not Feasible - Awaiting from SAP', 'Currently Not Feasible - Awaiting from SAP',
       COALESCE(MAX(p."sortOrder") FILTER (WHERE lower(trim(p.label)) IN ('awaiting vendor update', 'awaiting for customer action')), MIN(p."sortOrder") + 1),
       true, NOW(), NOW()
FROM "PicklistOption" p
WHERE p."listKey" = 'ticketStatus'
  AND NOT EXISTS (
    SELECT 1 FROM "PicklistOption" q
    WHERE q."clientId" = p."clientId" AND q."listKey" = 'ticketStatus'
      AND lower(trim(q.label)) = 'currently not feasible - awaiting from sap'
  )
GROUP BY p."clientId"
ON CONFLICT ("clientId", "listKey", value) DO NOTHING;
