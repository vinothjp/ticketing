-- Optional comment the provider sends with each customer approval (charge, FSD,
-- amount). The customer's own comment on a decision stays in "reason".
ALTER TABLE "ChangeRequestApproval" ADD COLUMN IF NOT EXISTS "requestComment" TEXT;
