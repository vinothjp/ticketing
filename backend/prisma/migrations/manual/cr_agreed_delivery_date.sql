-- The agreed delivery date, sent with the commercial amount at the Commercial
-- stage (client request): kept per send on the approval row, and on the CR.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "agreedDeliveryDate" TIMESTAMP(3);
ALTER TABLE "ChangeRequestApproval" ADD COLUMN IF NOT EXISTS "deliveryDate" TIMESTAMP(3);
