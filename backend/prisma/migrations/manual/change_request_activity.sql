-- Change request audit history + the link from a CR to the ticket it was
-- registered from. Idempotent: re-runs on every container start.

ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "ticketId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ChangeRequest_ticketId_key" ON "ChangeRequest"("ticketId");

CREATE TABLE IF NOT EXISTS "ChangeRequestActivity" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorName" TEXT,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChangeRequestActivity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ChangeRequestActivity_changeRequestId_createdAt_idx"
  ON "ChangeRequestActivity"("changeRequestId", "createdAt");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestActivity_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestActivity" ADD CONSTRAINT "ChangeRequestActivity_changeRequestId_fkey"
      FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- CRs registered from a ticket before the link existed say so in their first
-- Comments line ("Raised from ticket TCK-000123.").
UPDATE "ChangeRequest" cr
SET "ticketId" = t."id"
FROM "Ticket" t
WHERE cr."ticketId" IS NULL
  AND t."clientId" = cr."clientId"
  AND t."ticketNumber" = substring(cr."comments" from '^Raised from ticket (TCK-[0-9]+)\.')
  AND NOT EXISTS (SELECT 1 FROM "ChangeRequest" o WHERE o."ticketId" = t."id");

-- History for CRs that predate it, rebuilt from their own stamps — only for a
-- CR with no history at all, so it runs once per CR. Stage moves and sends for
-- approval left no stamp and can't be rebuilt.
WITH bare AS (
  SELECT cr.* FROM "ChangeRequest" cr
  WHERE NOT EXISTS (SELECT 1 FROM "ChangeRequestActivity" a WHERE a."changeRequestId" = cr."id")
)
INSERT INTO "ChangeRequestActivity" ("id", "clientId", "changeRequestId", "actorUserId", "actorName", "type", "summary", "meta", "createdAt")
SELECT gen_random_uuid()::text, b."clientId", b."id", b."createdBy", b."createdByName", 'CREATED',
       CASE WHEN t."ticketNumber" IS NOT NULL THEN 'Registered from ticket ' || t."ticketNumber" ELSE 'Change request created' END,
       '{"backfilled": true}'::jsonb, b."createdAt"
FROM bare b LEFT JOIN "Ticket" t ON t."id" = b."ticketId"
UNION ALL
SELECT gen_random_uuid()::text, b."clientId", b."id", b."decidedById", COALESCE(NULLIF(trim(u."name"), ''), u."username"),
       CASE WHEN b."approvalStatus" = 'APPROVED' THEN 'CUSTOMER_APPROVED' ELSE 'CUSTOMER_REJECTED' END,
       CASE WHEN b."approvalStatus" = 'APPROVED' THEN 'Approved by the customer'
            ELSE 'Rejected by the customer' || COALESCE(': ' || b."approvalReason", '') END,
       '{"backfilled": true}'::jsonb, b."decidedAt"
FROM bare b LEFT JOIN "User" u ON u."id" = b."decidedById"
WHERE b."decidedAt" IS NOT NULL AND b."approvalStatus" IN ('APPROVED', 'REJECTED')
UNION ALL
SELECT gen_random_uuid()::text, b."clientId", b."id", b."cabDecidedById", COALESCE(NULLIF(trim(u."name"), ''), u."username"),
       CASE WHEN b."cabApprovalStatus" = 'APPROVED' THEN 'CAB_APPROVED' ELSE 'CAB_REJECTED' END,
       CASE WHEN b."cabApprovalStatus" = 'APPROVED' THEN 'Approved by the Change Approval Board'
            ELSE 'Rejected by the Change Approval Board' END,
       '{"backfilled": true}'::jsonb, b."cabDecidedAt"
FROM bare b LEFT JOIN "User" u ON u."id" = b."cabDecidedById"
WHERE b."cabDecidedAt" IS NOT NULL AND b."cabApprovalStatus" IN ('APPROVED', 'REJECTED');
