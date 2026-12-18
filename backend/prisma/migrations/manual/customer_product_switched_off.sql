-- Per-client product switch on the client's product screen: the whole product
-- switched off for that client (modules or none). The per-module choices in
-- "inactiveModuleIds" are left untouched underneath, so switching back on
-- restores them. Default off = every existing product stays as it is.
ALTER TABLE "CustomerCompanyProduct" ADD COLUMN IF NOT EXISTS "switchedOff" BOOLEAN NOT NULL DEFAULT false;
