-- The CAB Evaluation stage is renamed Commercial (client request). Idempotent:
-- every statement only touches rows still carrying the old name.
UPDATE "ChangeRequest" SET "stage" = 'Commercial' WHERE "stage" = 'CAB Evaluation';

-- Stage notes are keyed by stage name.
UPDATE "ChangeRequest"
SET "stageNotes" = ("stageNotes" - 'CAB Evaluation') || jsonb_build_object('Commercial', "stageNotes" -> 'CAB Evaluation')
WHERE jsonb_typeof("stageNotes") = 'object' AND "stageNotes" ? 'CAB Evaluation';

-- The audit trail: stage-move summaries and their from/to.
UPDATE "ChangeRequestActivity" SET "summary" = replace("summary", 'CAB Evaluation', 'Commercial') WHERE "summary" LIKE '%CAB Evaluation%';
UPDATE "ChangeRequestActivity" SET "meta" = jsonb_set("meta", '{from}', '"Commercial"') WHERE "meta" ->> 'from' = 'CAB Evaluation';
UPDATE "ChangeRequestActivity" SET "meta" = jsonb_set("meta", '{to}', '"Commercial"') WHERE "meta" ->> 'to' = 'CAB Evaluation';
