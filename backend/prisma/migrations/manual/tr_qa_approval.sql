-- CustomerCompanyProduct.trQaApproval (client request — TR Review): the
-- customer's approval before QA gets its own switch, split from the one before
-- production (`trPrdApproval`), which until now governed both.
--
-- Added and copied from `trPrdApproval` in one step, only when the column is
-- first added, so every client keeps exactly the flow it has today and a re-run
-- never overwrites an admin's later choice. Apply it BEFORE the backend restarts
-- on the new schema: `prisma db push` would otherwise add the column itself
-- (default true) and the copy below would be skipped.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'CustomerCompanyProduct' AND column_name = 'trQaApproval'
  ) THEN
    ALTER TABLE "CustomerCompanyProduct" ADD COLUMN "trQaApproval" BOOLEAN NOT NULL DEFAULT true;
    UPDATE "CustomerCompanyProduct" SET "trQaApproval" = "trPrdApproval";
  END IF;
END $$;
