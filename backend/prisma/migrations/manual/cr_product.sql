-- Change requests record the client product (and optionally the module) they
-- are on — picked on both New Change Request forms. Older CRs keep null.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "productId" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "productName" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "moduleId" TEXT;
