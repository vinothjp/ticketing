-- Attendance location check (client request): a customer-visit check-in is
-- checked against the client's locations; outside them the employee may ask for
-- an exception, which an Admin approves or rejects. Idempotent.
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkInDistanceM" INTEGER;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutDistanceM" INTEGER;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "customerLocationId" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "customerLocationName" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "exceptionDecidedAt" TIMESTAMP(3);
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "exceptionDecidedById" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "exceptionDecisionNote" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "exceptionReason" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "exceptionStatus" TEXT;
