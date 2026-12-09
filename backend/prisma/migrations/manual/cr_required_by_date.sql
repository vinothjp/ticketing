-- The customer's "Required by date" on their New Change Request form (client
-- request) — shown on the CR's Details, enforced nowhere. Idempotent.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "requiredByDate" TIMESTAMP(3);
