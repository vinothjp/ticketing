-- Client locations (client request): a client's sites with coordinates, for the
-- attendance customer-visit check. Several per client, none required.
-- Idempotent — the production entrypoint runs every manual file on each start.
CREATE TABLE IF NOT EXISTS "CustomerLocation" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "customerCompanyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radiusMeters" INTEGER NOT NULL DEFAULT 200,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerLocation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CustomerLocation_customerCompanyId_idx" ON "CustomerLocation"("customerCompanyId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CustomerLocation_customerCompanyId_fkey') THEN
    ALTER TABLE "CustomerLocation" ADD CONSTRAINT "CustomerLocation_customerCompanyId_fkey"
      FOREIGN KEY ("customerCompanyId") REFERENCES "CustomerCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
