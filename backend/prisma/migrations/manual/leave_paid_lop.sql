-- Paid leave / permissions per payroll month (client request): beyond them a
-- leave or permission is LOP, worked out on read (leave/paid-leave.ts).
-- null = no paid limit, so nothing changes for an organization that leaves them blank.
-- Idempotent.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "paidLeavesPerMonth" DOUBLE PRECISION;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "paidPermissionsPerMonth" INTEGER;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "payrollStartDay" INTEGER;
