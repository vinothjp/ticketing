-- UAT run by the customer (client request): kickoff / closure stamps on the CR,
-- the Scenarios and Defects grids, and time logged on defects. Idempotent.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "uatStartedAt" TIMESTAMP(3);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "uatStartedByName" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "uatClosedAt" TIMESTAMP(3);
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "uatClosedByName" TEXT;

CREATE TABLE IF NOT EXISTS "ChangeRequestUatScenario" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "scenario" TEXT NOT NULL,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "clientRepresentative" TEXT,
    "status" TEXT,
    "clientRemarks" TEXT,
    "ownership" TEXT,
    "consultantRemarks" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChangeRequestUatScenario_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ChangeRequestUatDefect" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "defectNumber" INTEGER NOT NULL,
    "scenarioId" TEXT,
    "description" TEXT NOT NULL,
    "assigneeUserId" TEXT,
    "status" TEXT NOT NULL,
    "comments" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ChangeRequestUatDefect_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "ChangeRequestUatDefectTime" (
    "id" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "hours" DECIMAL(65,30) NOT NULL,
    "note" TEXT,
    "userId" TEXT,
    "userName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChangeRequestUatDefectTime_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ChangeRequestUatScenario_changeRequestId_idx" ON "ChangeRequestUatScenario"("changeRequestId");
CREATE INDEX IF NOT EXISTS "ChangeRequestUatDefect_assigneeUserId_idx" ON "ChangeRequestUatDefect"("assigneeUserId");
CREATE UNIQUE INDEX IF NOT EXISTS "ChangeRequestUatDefect_changeRequestId_defectNumber_key" ON "ChangeRequestUatDefect"("changeRequestId", "defectNumber");
CREATE INDEX IF NOT EXISTS "ChangeRequestUatDefectTime_defectId_idx" ON "ChangeRequestUatDefectTime"("defectId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestUatScenario_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestUatScenario" ADD CONSTRAINT "ChangeRequestUatScenario_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestUatDefect_changeRequestId_fkey') THEN
    ALTER TABLE "ChangeRequestUatDefect" ADD CONSTRAINT "ChangeRequestUatDefect_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestUatDefect_scenarioId_fkey') THEN
    ALTER TABLE "ChangeRequestUatDefect" ADD CONSTRAINT "ChangeRequestUatDefect_scenarioId_fkey" FOREIGN KEY ("scenarioId") REFERENCES "ChangeRequestUatScenario"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestUatDefectTime_defectId_fkey') THEN
    ALTER TABLE "ChangeRequestUatDefectTime" ADD CONSTRAINT "ChangeRequestUatDefectTime_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "ChangeRequestUatDefect"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
