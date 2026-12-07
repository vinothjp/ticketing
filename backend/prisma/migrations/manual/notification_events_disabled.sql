-- Email Configuration: events an organization has switched off (client request).
-- Idempotent.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "disabledNotificationEvents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
