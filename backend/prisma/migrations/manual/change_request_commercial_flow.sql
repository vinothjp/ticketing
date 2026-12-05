-- Change Request commercial flow (client request): Commercial / Free review,
-- functional agent, three customer approvals (charge, FSD, quote), a chat and
-- implementation tasks. Idempotent — runs on every container start.

ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "billing" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "commercialAmount" DECIMAL(65,30);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "fsdComments" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "functionalAgentName" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "functionalAgentUserId" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "reviewedById" TEXT;

CREATE TABLE IF NOT EXISTS "ChangeRequestApproval" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(65,30),
    "reason" TEXT,
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "ChangeRequestApproval_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ChangeRequestMessage" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "authorName" TEXT,
    "fromCustomer" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "attachments" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChangeRequestMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ChangeRequestTask" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "taskNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "assigneeUserId" TEXT,
    "dueDate" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChangeRequestTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ChangeRequestApproval_changeRequestId_kind_idx" ON "ChangeRequestApproval"("changeRequestId", "kind");
CREATE INDEX IF NOT EXISTS "ChangeRequestMessage_changeRequestId_createdAt_idx" ON "ChangeRequestMessage"("changeRequestId", "createdAt");
CREATE INDEX IF NOT EXISTS "ChangeRequestTask_assigneeUserId_idx" ON "ChangeRequestTask"("assigneeUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "ChangeRequestTask_changeRequestId_taskNumber_key" ON "ChangeRequestTask"("changeRequestId", "taskNumber");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestApproval_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestApproval" ADD CONSTRAINT "ChangeRequestApproval_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestMessage_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestMessage" ADD CONSTRAINT "ChangeRequestMessage_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestTask_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestTask" ADD CONSTRAINT "ChangeRequestTask_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
