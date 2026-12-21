-- Leave & Permission: a request to cancel an approved leave / permission (client request). Idempotent.
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelRequestStatus" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelRequestNote" TEXT;
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelRequestedAt" TIMESTAMP(3);
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelDecidedById" TEXT;
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelDecidedAt" TIMESTAMP(3);
ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "cancelDecisionNote" TEXT;
