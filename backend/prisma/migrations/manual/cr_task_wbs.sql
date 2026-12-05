-- Change request tasks as a WBS tree (client request — the Projects WBS rules):
-- a sub-task names its parent, siblings order by sortOrder. Idempotent.
ALTER TABLE "ChangeRequestTask" ADD COLUMN IF NOT EXISTS "parentTaskId" TEXT;
ALTER TABLE "ChangeRequestTask" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "ChangeRequestTask_parentTaskId_idx" ON "ChangeRequestTask"("parentTaskId");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChangeRequestTask_parentTaskId_fkey') THEN
    ALTER TABLE "ChangeRequestTask" ADD CONSTRAINT "ChangeRequestTask_parentTaskId_fkey"
      FOREIGN KEY ("parentTaskId") REFERENCES "ChangeRequestTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
-- Existing tasks keep their order: sortOrder follows the task number.
UPDATE "ChangeRequestTask" SET "sortOrder" = "taskNumber" WHERE "sortOrder" = 0 AND "parentTaskId" IS NULL;
