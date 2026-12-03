-- The ticket template category "Change" is now "Change Request" (client request).
-- A ticket on a template of this category is registered in Change Management
-- (tickets/change-request-register.ts), which keys on the new name.
UPDATE "Template" SET "category" = 'Change Request' WHERE "category" = 'Change';

-- The Change Request template asks what Change Management's New Change Request
-- form asks (client request), so the CR registered from the ticket arrives
-- complete — ready to send for customer approval, which needs Description,
-- Objective and Reason for the change:
--   Subject* · Description* · Priority · Change type · Change group · CR type ·
--   Objective* · Reason for the change* · Benefit to the customer
-- (Title = Subject; the customer is the ticket's own client.) Risk level,
-- Rollback plan and Scheduled window are not on that form and go. The three
-- dropdowns take the tenant's own Change Management lists, values and labels
-- alike, falling back to that module's defaults when a list was never seeded.
--
-- Runs once per template: only one without the Objective field is reworked, so
-- an admin's later edits on the Template Designer survive every restart.
DO $$
DECLARE
  t RECORD;
  opts_type jsonb;
  opts_group jsonb;
  opts_cr jsonb;
BEGIN
  FOR t IN
    SELECT tp."id", tp."clientId" FROM "Template" tp
    WHERE tp."category" = 'Change Request'
      AND NOT EXISTS (SELECT 1 FROM "TemplateField" f WHERE f."templateId" = tp."id" AND f."fieldKey" = 'cf_objective')
  LOOP
    SELECT COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('label', o."label", 'value', o."value") ORDER BY o."sortOrder")
         FROM "ChangeRequestOption" o WHERE o."clientId" = t."clientId" AND o."listKey" = 'change_type' AND o."isActive"),
      '[{"label":"Emergency","value":"Emergency"},{"label":"Major","value":"Major"},{"label":"Minor","value":"Minor"},{"label":"Standard","value":"Standard"}]'::jsonb)
      INTO opts_type;
    SELECT COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('label', o."label", 'value', o."value") ORDER BY o."sortOrder")
         FROM "ChangeRequestOption" o WHERE o."clientId" = t."clientId" AND o."listKey" = 'change_group' AND o."isActive"),
      '[{"label":"Infrastructure","value":"Infrastructure"},{"label":"Software","value":"Software"}]'::jsonb)
      INTO opts_group;
    SELECT COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('label', o."label", 'value', o."value") ORDER BY o."sortOrder")
         FROM "ChangeRequestOption" o WHERE o."clientId" = t."clientId" AND o."listKey" = 'type' AND o."isActive"),
      '[{"label":"New Feature","value":"New Feature"},{"label":"Enhancement","value":"Enhancement"},{"label":"Bug Fix","value":"Bug Fix"},{"label":"Config Change","value":"Config Change"}]'::jsonb)
      INTO opts_cr;

    DELETE FROM "TemplateField"
    WHERE "templateId" = t."id" AND "fieldKey" IN ('cf_risk_level', 'cf_rollback_plan', 'cf_scheduled_window');

    -- The system fields lead, as on the New Change Request form.
    INSERT INTO "TemplateField" ("id", "templateId", "fieldKey", "isCustom", "visibility", "requirement", "sortOrder", "createdAt", "updatedAt")
    VALUES
      (gen_random_uuid()::text, t."id", 'subject',     false, 'VISIBLE', 'MANDATORY', 0, now(), now()),
      (gen_random_uuid()::text, t."id", 'description', false, 'VISIBLE', 'MANDATORY', 1, now(), now()),
      (gen_random_uuid()::text, t."id", 'priority',    false, 'VISIBLE', 'OPTIONAL',  2, now(), now())
    ON CONFLICT ("templateId", "fieldKey") DO UPDATE
      SET "visibility" = 'VISIBLE', "requirement" = EXCLUDED."requirement", "sortOrder" = EXCLUDED."sortOrder", "updatedAt" = now();

    INSERT INTO "TemplateField" ("id", "templateId", "fieldKey", "isCustom", "label", "dataType", "group", "options", "visibility", "requirement", "sortOrder", "createdAt", "updatedAt")
    VALUES
      (gen_random_uuid()::text, t."id", 'cf_change_type',             true, 'Change type',             'SELECT',   'ticket_info',   opts_type,  'VISIBLE', 'OPTIONAL',  3, now(), now()),
      (gen_random_uuid()::text, t."id", 'cf_change_group',            true, 'Change group',            'SELECT',   'ticket_info',   opts_group, 'VISIBLE', 'OPTIONAL',  4, now(), now()),
      (gen_random_uuid()::text, t."id", 'cf_cr_type',                 true, 'CR type',                 'SELECT',   'ticket_info',   opts_cr,    'VISIBLE', 'OPTIONAL',  5, now(), now()),
      (gen_random_uuid()::text, t."id", 'cf_objective',               true, 'Objective',               'TEXTAREA', 'ticket_detail', NULL,       'VISIBLE', 'MANDATORY', 6, now(), now()),
      (gen_random_uuid()::text, t."id", 'cf_reason_for_the_change',   true, 'Reason for the change',   'TEXTAREA', 'ticket_detail', NULL,       'VISIBLE', 'MANDATORY', 7, now(), now()),
      (gen_random_uuid()::text, t."id", 'cf_benefit_to_the_customer', true, 'Benefit to the customer', 'TEXTAREA', 'ticket_detail', NULL,       'VISIBLE', 'OPTIONAL',  8, now(), now())
    ON CONFLICT ("templateId", "fieldKey") DO UPDATE
      SET "label" = EXCLUDED."label", "dataType" = EXCLUDED."dataType", "group" = EXCLUDED."group",
          "options" = EXCLUDED."options", "visibility" = 'VISIBLE', "requirement" = EXCLUDED."requirement",
          "sortOrder" = EXCLUDED."sortOrder", "updatedAt" = now();

    -- Anything else an admin had added keeps its place, after the form's fields.
    UPDATE "TemplateField" SET "sortOrder" = "sortOrder" + 100
    WHERE "templateId" = t."id" AND "fieldKey" NOT IN (
      'subject', 'description', 'priority', 'cf_change_type', 'cf_change_group', 'cf_cr_type',
      'cf_objective', 'cf_reason_for_the_change', 'cf_benefit_to_the_customer');
  END LOOP;
END $$;
