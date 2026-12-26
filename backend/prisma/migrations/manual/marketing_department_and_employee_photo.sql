-- Marketing auto-attendance (client request): an Employee Master photo, a marker
-- on attendance written by trips, and "Marketing" on every tenant's department
-- list (only where the list exists and has no such value yet). Idempotent.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "photoUrl" TEXT;
ALTER TABLE "Attendance" ADD COLUMN IF NOT EXISTS "source" TEXT;

INSERT INTO "PicklistOption" ("id", "clientId", "listKey", "value", "label", "sortOrder", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, d."clientId", 'employeeDepartment', 'Marketing', 'Marketing', d.next_order, true, now(), now()
FROM (
  SELECT "clientId", MAX("sortOrder") + 1 AS next_order
  FROM "PicklistOption" WHERE "listKey" = 'employeeDepartment' GROUP BY "clientId"
) d
WHERE NOT EXISTS (
  SELECT 1 FROM "PicklistOption" p
  WHERE p."clientId" = d."clientId" AND p."listKey" = 'employeeDepartment' AND lower(trim(p."value")) = 'marketing'
);
