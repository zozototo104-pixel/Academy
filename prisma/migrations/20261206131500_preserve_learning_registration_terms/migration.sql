BEGIN;

ALTER TABLE "AdmissionApplication" ADD COLUMN "deferredStudyProgramId" TEXT;
ALTER TABLE "Enrollment" ADD COLUMN "legacyBookAccess" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Book" ADD COLUMN "availableToLegacyStudents" BOOLEAN NOT NULL DEFAULT false;

-- The application route records this exact JSON prefix alongside the signed notice.
-- Historic applications without a matching consent keep their original terms.
UPDATE "AdmissionApplication" AS application
SET "deferredStudyProgramId" = application."programId"
WHERE application."programId" IS NOT NULL AND EXISTS (
  SELECT 1 FROM "AuditLog" AS audit
  WHERE audit.entity = 'AdmissionApplication' AND audit."entityId" = application.id
    AND audit.action = 'DEFERRED_STUDY_ACKNOWLEDGED'
    AND starts_with(audit.details, '{"programId":' || to_json(application."programId")::text || ',')
);

-- Recover the ordinary library preceding the first recorded opt-in. An early
-- publication opens with no prior students and never had an ordinary library.
CREATE TEMP TABLE legacy_library_cutoff ON COMMIT DROP AS
WITH first_opt_in AS (
  SELECT plan."programId", MIN(event."createdAt") AS cutoff
  FROM "ProgramLearningPlan" AS plan
  JOIN "AuditLog" AS event ON event."entityId" = plan."programId"
    AND event.entity = 'ProgramLearningPlan' AND event.action = 'LEARNING_DEFERRED_ENROLLMENT_CHANGED'
    AND starts_with(event.details, '{"enabled":true,')
  WHERE plan."progressiveMaterialsEnabled"
  GROUP BY plan."programId"
)
SELECT c.* FROM first_opt_in AS c
WHERE NOT EXISTS (
  SELECT 1 FROM "AuditLog" AS publication
  WHERE publication."entityId" = c."programId" AND publication.entity = 'Program'
    AND publication.action = 'LEARNING_REGISTRATION_PUBLISHED' AND publication."createdAt" <= c.cutoff
);

UPDATE "Enrollment" AS enrollment SET "legacyBookAccess" = true
FROM legacy_library_cutoff AS c
WHERE enrollment."programId" = c."programId" AND enrollment."createdAt" < c.cutoff;

UPDATE "Book" AS book SET "availableToLegacyStudents" = true
FROM legacy_library_cutoff AS c
WHERE book."programId" = c."programId" AND book."createdAt" < c.cutoff;

COMMIT;
