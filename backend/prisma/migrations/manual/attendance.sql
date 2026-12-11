-- Attendance / Field Visit (client request): one check-in and check-out per
-- staff member per day, with a live photo and GPS each time. Idempotent.
CREATE TABLE IF NOT EXISTS "Attendance" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attendanceDate" TEXT NOT NULL,
    "locationType" TEXT NOT NULL,
    "customerCompanyId" TEXT,
    "customerName" TEXT,
    "checkInAt" TIMESTAMP(3) NOT NULL,
    "checkInPhoto" TEXT NOT NULL,
    "checkInLat" DOUBLE PRECISION NOT NULL,
    "checkInLng" DOUBLE PRECISION NOT NULL,
    "checkInAccuracy" DOUBLE PRECISION,
    "checkOutAt" TIMESTAMP(3),
    "checkOutPhoto" TEXT,
    "checkOutLat" DOUBLE PRECISION,
    "checkOutLng" DOUBLE PRECISION,
    "checkOutAccuracy" DOUBLE PRECISION,
    "durationMinutes" INTEGER,
    "missedReason" TEXT,
    "missedLeftAt" TIMESTAMP(3),
    "missedSubmittedAt" TIMESTAMP(3),
    "missedStatus" TEXT,
    "missedDecidedById" TEXT,
    "missedDecidedAt" TIMESTAMP(3),
    "missedDecisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Attendance_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Attendance_clientId_attendanceDate_idx" ON "Attendance"("clientId", "attendanceDate");
CREATE UNIQUE INDEX IF NOT EXISTS "Attendance_userId_attendanceDate_key" ON "Attendance"("userId", "attendanceDate");
