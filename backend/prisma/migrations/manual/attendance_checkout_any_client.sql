-- Attendance: a customer-visit check-out may be at any client's location
-- (client request). Records where it matched. Idempotent.
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutCustomerCompanyId" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutCustomerName" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "checkOutLocationName" TEXT;
