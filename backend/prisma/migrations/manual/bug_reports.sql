-- Ticketing Bug Reporting (client request): the Organization screen's developer,
-- BUG-000001 numbering, and the bug reports with their comments and history.
-- Idempotent — re-runs on every container start.

ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "bugSequence" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "developerUserId" TEXT;

CREATE TABLE IF NOT EXISTS "BugReport" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "bugNumber" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "screen" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "reportedById" TEXT NOT NULL,
    "reportedByName" TEXT NOT NULL,
    "fixedAt" TIMESTAMP(3),
    "fixedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "reopenedCount" INTEGER NOT NULL DEFAULT 0,
    "reopenReason" TEXT,
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BugReport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BugComment" (
    "id" TEXT NOT NULL,
    "bugId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BugComment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BugActivity" (
    "id" TEXT NOT NULL,
    "bugId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BugActivity_pkey" PRIMARY KEY ("id")
);

-- The developer's fix notes (Resolution tab).
ALTER TABLE "BugReport" ADD COLUMN IF NOT EXISTS "resolution" TEXT;
-- Conversation messages: Chat or Email reply.
ALTER TABLE "BugComment" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'CHAT';
ALTER TABLE "BugComment" ADD COLUMN IF NOT EXISTS "emailTo" TEXT;
ALTER TABLE "BugComment" ADD COLUMN IF NOT EXISTS "emailStatus" TEXT;

CREATE INDEX IF NOT EXISTS "BugReport_clientId_status_idx" ON "BugReport"("clientId", "status");
CREATE INDEX IF NOT EXISTS "BugReport_reportedById_idx" ON "BugReport"("reportedById");
CREATE UNIQUE INDEX IF NOT EXISTS "BugReport_clientId_bugNumber_key" ON "BugReport"("clientId", "bugNumber");
CREATE INDEX IF NOT EXISTS "BugComment_bugId_idx" ON "BugComment"("bugId");
CREATE INDEX IF NOT EXISTS "BugActivity_bugId_createdAt_idx" ON "BugActivity"("bugId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BugComment_bugId_fkey') THEN
    ALTER TABLE "BugComment" ADD CONSTRAINT "BugComment_bugId_fkey" FOREIGN KEY ("bugId") REFERENCES "BugReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BugActivity_bugId_fkey') THEN
    ALTER TABLE "BugActivity" ADD CONSTRAINT "BugActivity_bugId_fkey" FOREIGN KEY ("bugId") REFERENCES "BugReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
