-- Email Configuration: the starred recipient per event (client request). An
-- event with a star sends one email — the starred recipient in To, everyone
-- else it emails on CC. No star = separate emails, as before. Idempotent.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "notificationMainRecipients" JSONB NOT NULL DEFAULT '{}';
