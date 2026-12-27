-- Travel & Client Visits (client request): one row per trip leg — odometer, photos,
-- GPS (captured, never checked), toll. Idempotent.
-- CreateTable
CREATE TABLE IF NOT EXISTS "TravelTrip" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "travelDate" TEXT NOT NULL,
    "vehicle" TEXT NOT NULL,
    "destinationType" TEXT NOT NULL,
    "customerCompanyId" TEXT,
    "customerName" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "startOdometer" DOUBLE PRECISION NOT NULL,
    "startPhoto" TEXT NOT NULL,
    "startLat" DOUBLE PRECISION NOT NULL,
    "startLng" DOUBLE PRECISION NOT NULL,
    "startAccuracy" DOUBLE PRECISION,
    "endAt" TIMESTAMP(3),
    "endOdometer" DOUBLE PRECISION,
    "endPhoto" TEXT,
    "endLat" DOUBLE PRECISION,
    "endLng" DOUBLE PRECISION,
    "endAccuracy" DOUBLE PRECISION,
    "distanceKm" DOUBLE PRECISION,
    "toll" BOOLEAN NOT NULL DEFAULT false,
    "tollAmount" DOUBLE PRECISION,
    "tollReceipt" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TravelTrip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TravelTrip_clientId_travelDate_idx" ON "TravelTrip"("clientId", "travelDate");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TravelTrip_userId_endAt_idx" ON "TravelTrip"("userId", "endAt");

