-- Organization screen setting (client request): whether the Clients import
-- sends the welcome email to each customer admin it creates. Off by default.
-- Idempotent — re-runs on every container start.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "welcomeEmailsOnImport" BOOLEAN NOT NULL DEFAULT false;
