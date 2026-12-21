-- Leave & Permission (client request). Idempotent: re-run on every container start.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "permissionHoursPerMonth" DOUBLE PRECISION;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "leaveApprovalScope" TEXT NOT NULL DEFAULT 'IMMEDIATE';
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "leaveSequence" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "LeaveRequest" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "leaveType" TEXT,
    "fromDate" TEXT NOT NULL,
    "toDate" TEXT NOT NULL,
    "dayPart" TEXT NOT NULL DEFAULT 'FULL',
    "days" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "startTime" TEXT,
    "endTime" TEXT,
    "minutes" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "createdById" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LeaveRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LeaveRequest_clientId_requestNumber_key" ON "LeaveRequest"("clientId", "requestNumber");
CREATE INDEX IF NOT EXISTS "LeaveRequest_clientId_userId_fromDate_idx" ON "LeaveRequest"("clientId", "userId", "fromDate");
CREATE INDEX IF NOT EXISTS "LeaveRequest_clientId_status_idx" ON "LeaveRequest"("clientId", "status");
