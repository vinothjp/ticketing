-- When a customer admin was last sent the welcome email (client request): the
-- Clients screen's Send welcome emails skips anyone already sent unless ticked.
-- No back-fill, by client decision: admins that exist when this runs read
-- "Not sent". Idempotent — re-runs on every container start.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "welcomeSentAt" TIMESTAMP(3);
