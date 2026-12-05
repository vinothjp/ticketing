-- The Review stage is written by the customer and acknowledged by the provider,
-- which closes the change request (client request). Idempotent.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "customerReview" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "customerReviewAt" TIMESTAMP(3);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "customerReviewByName" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "reviewAcknowledgedAt" TIMESTAMP(3);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "reviewAcknowledgedById" TEXT;
