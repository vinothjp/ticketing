-- Two agents on a change request (client request): the FSD approval agent,
-- named at the Submission review, writes the FSD (Submission + Planning only);
-- the functional agent is picked by an Admin once the commercial amount is
-- approved (a Free change: once the FSD is approved). Idempotent.
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "fsdAgentUserId" TEXT;
ALTER TABLE "ChangeRequest" ADD COLUMN IF NOT EXISTS "fsdAgentName" TEXT;

-- CRs reviewed before: the agent named at Submission was both. A new CR always
-- gets its FSD agent before its functional agent, so this touches only those.
UPDATE "ChangeRequest"
   SET "fsdAgentUserId" = "functionalAgentUserId", "fsdAgentName" = "functionalAgentName"
 WHERE "fsdAgentUserId" IS NULL AND "functionalAgentUserId" IS NOT NULL;
