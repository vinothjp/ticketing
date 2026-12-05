-- The FSD files sent with each approval request, snapshotted so the FSD audit
-- grid keeps every version after a re-upload (client request). Idempotent.
ALTER TABLE "ChangeRequestApproval" ADD COLUMN IF NOT EXISTS "files" JSONB NOT NULL DEFAULT '[]';
