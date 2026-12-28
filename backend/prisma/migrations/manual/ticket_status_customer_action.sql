-- "Awaiting Vendor Update" now reads "Awaiting for Customer Action" (client request).
-- Only the label changes: the stored value stays 'Awaiting Vendor Update', so every
-- ticket already on it keeps it, and the code that matches on the label
-- (tickets/auto-assign.ts FREE_STATUS_LABELS, the dashboard's tile colours) knows both.
-- Idempotent: once renamed, re-running matches nothing.
UPDATE "PicklistOption"
SET label = 'Awaiting for Customer Action', "updatedAt" = NOW()
WHERE "listKey" = 'ticketStatus'
  AND value = 'Awaiting Vendor Update'
  AND lower(trim(label)) = 'awaiting vendor update';
