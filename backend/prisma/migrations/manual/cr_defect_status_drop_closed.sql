-- The UAT defect statuses "Retest" and "Closed" are dropped (client request:
-- Open · In progress · Fixed; the customer's retest is the scenario's Pass).
-- Idempotent. Only the *seeded* values go (seeded rows carry no "createdBy"),
-- so a value an admin adds back on the Option List screen survives the re-run
-- this file gets on every container start.

-- Defects standing on a seeded value being dropped move to "Fixed" first.
UPDATE "ChangeRequestUatDefect" d
   SET "status" = 'Fixed', "updatedAt" = CURRENT_TIMESTAMP
 WHERE d."status" IN ('Retest', 'Closed')
   AND EXISTS (SELECT 1 FROM "ChangeRequestOption" o
                WHERE o."clientId" = d."clientId" AND o."listKey" = 'defect_status'
                  AND o."value" = d."status" AND o."createdBy" IS NULL);

DELETE FROM "ChangeRequestOption"
 WHERE "listKey" = 'defect_status' AND "value" IN ('Retest', 'Closed') AND "createdBy" IS NULL;
