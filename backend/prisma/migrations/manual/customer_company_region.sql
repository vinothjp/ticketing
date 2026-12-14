-- Client's region: free text on the New / Edit Client pages (client request).
ALTER TABLE "CustomerCompany" ADD COLUMN IF NOT EXISTS "region" TEXT;
