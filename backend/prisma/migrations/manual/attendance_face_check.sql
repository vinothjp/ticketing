-- Face check at attendance (client request): check-in / check-out (and a
-- Marketing employee's first trip of the day) compare the live photo with the
-- Employee Master photo, self-hosted (face-api in the backend, no outside
-- service). Idempotent.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "faceDescriptor" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[];
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "faceDescriptorFor" TEXT;

ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkInFaceDistance" DOUBLE PRECISION;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkInFaceStatus" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutFaceDistance" DOUBLE PRECISION;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutFaceStatus" TEXT;

ALTER TABLE "TravelTrip" ADD COLUMN IF NOT EXISTS "faceDistance" DOUBLE PRECISION;
ALTER TABLE "TravelTrip" ADD COLUMN IF NOT EXISTS "facePhoto" TEXT;
ALTER TABLE "TravelTrip" ADD COLUMN IF NOT EXISTS "faceStatus" TEXT;

CREATE TABLE IF NOT EXISTS "FaceCheckRound" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "attendanceDate" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "failedTries" INTEGER NOT NULL DEFAULT 0,
    "lastDistance" DOUBLE PRECISION,
    "engineFailed" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'TRYING',
    "photo" TEXT,
    "punch" JSONB,
    "attendanceId" TEXT,
    "tripId" TEXT,
    "requestedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FaceCheckRound_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FaceCheckRound_clientId_status_idx" ON "FaceCheckRound"("clientId", "status");
CREATE INDEX IF NOT EXISTS "FaceCheckRound_userId_kind_attendanceDate_idx" ON "FaceCheckRound"("userId", "kind", "attendanceDate");
