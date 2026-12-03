-- Technical assistance categories ticked per client product (client product
-- screen). Only these are offered on that client's tickets.
--
-- Clients that already had the product keep every category the product has,
-- so nothing they were using disappears; an admin unticks from there. The
-- back-fill runs only in the same step that adds the column, so a re-run never
-- re-ticks a category an admin has since unticked. Must therefore run BEFORE
-- the backend restarts on the new schema (db push would add the column empty).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'CustomerCompanyProduct' AND column_name = 'techCategories'
  ) THEN
    ALTER TABLE "CustomerCompanyProduct" ADD COLUMN "techCategories" TEXT[] DEFAULT ARRAY[]::TEXT[];
    UPDATE "CustomerCompanyProduct" cp
       SET "techCategories" = p."techCategories"
      FROM "Product" p
     WHERE p.id = cp."productId";
  END IF;
END $$;
