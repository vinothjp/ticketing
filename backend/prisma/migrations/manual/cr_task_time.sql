-- Hours booked on Change Request tasks (client request — like a UAT defect's):
-- Completed books the time the task took, entries summed. Idempotent.
CREATE TABLE IF NOT EXISTS "ChangeRequestTaskTime" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "hours" DECIMAL(65,30) NOT NULL,
    "note" TEXT,
    "userId" TEXT,
    "userName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChangeRequestTaskTime_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ChangeRequestTaskTime_taskId_idx" ON "ChangeRequestTaskTime"("taskId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestTaskTime_taskId_fkey') THEN
    ALTER TABLE "ChangeRequestTaskTime" ADD CONSTRAINT "ChangeRequestTaskTime_taskId_fkey"
      FOREIGN KEY ("taskId") REFERENCES "ChangeRequestTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
