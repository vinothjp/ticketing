-- An organization's edited email templates (client request). No row means the
-- built-in default, which reproduces the wording sent before. Idempotent.
CREATE TABLE IF NOT EXISTS "EmailTemplate" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "variant" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL,
    "intro" TEXT NOT NULL,
    "tableHeading" TEXT,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "sections" JSONB NOT NULL DEFAULT '[]',
    "outro" TEXT,
    "thanks" TEXT,
    "signOff" TEXT,
    "linkLabel" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    CONSTRAINT "EmailTemplate_pkey" PRIMARY KEY ("id")
);
-- A copy created before variants existed gets the column.
ALTER TABLE "EmailTemplate" ADD COLUMN IF NOT EXISTS "variant" TEXT NOT NULL DEFAULT '';
DROP INDEX IF EXISTS "EmailTemplate_clientId_event_recipient_key";
CREATE UNIQUE INDEX IF NOT EXISTS "EmailTemplate_clientId_event_recipient_variant_key" ON "EmailTemplate"("clientId", "event", "recipient", "variant");
