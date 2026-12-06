BEGIN;

-- Older deployments read the first opt-in as the only cutoff. A documented
-- opt-out followed by opt-in can prove another interval of ordinary access,
-- but only if no cohort or material had entered the scoped delivery path.
CREATE TEMP TABLE proven_ordinary_library_reopens ON COMMIT DROP AS
WITH history AS (
  SELECT plan."programId", event."createdAt",
    CASE
      WHEN starts_with(event.details, '{"enabled":true,') THEN true
      WHEN starts_with(event.details, '{"enabled":false,') THEN false
    END AS enabled,
    event.id
  FROM "ProgramLearningPlan" plan
  JOIN "AuditLog" event ON event."entityId" = plan."programId"
    AND event.entity = 'ProgramLearningPlan'
    AND event.action = 'LEARNING_DEFERRED_ENROLLMENT_CHANGED'
  WHERE plan."progressiveMaterialsEnabled"
), transitions AS (
  SELECT "programId", enabled, "createdAt",
    lag(enabled) OVER lane AS previously_enabled,
    lead(enabled) OVER lane AS next_enabled,
    lead("createdAt") OVER lane AS next_at
  FROM history
  WINDOW lane AS (PARTITION BY "programId" ORDER BY "createdAt", id)
)
SELECT t."programId", max(t.next_at) AS cutoff
FROM transitions t
WHERE t.enabled IS FALSE AND t.previously_enabled IS TRUE
  AND t.next_enabled IS TRUE AND t.next_at > t."createdAt"
  AND NOT EXISTS (
    SELECT 1 FROM "AuditLog" publication
    WHERE publication.entity = 'Program'
      AND publication."entityId" = t."programId"
      AND publication.action = 'LEARNING_REGISTRATION_PUBLISHED'
      AND publication."createdAt" <= t.next_at
  )
  AND NOT EXISTS (
    SELECT 1 FROM "LearningCohort" cohort
    WHERE cohort."programId" = t."programId" AND cohort."activatedAt" <= t.next_at
  )
  AND NOT EXISTS (
    SELECT 1 FROM "LearningMaterialMilestone" milestone
    WHERE milestone."programId" = t."programId" AND milestone."releasedAt" <= t.next_at
  )
  -- A later withdrawal clears releasedAt. Keep those historical cases
  -- out of this repair using both surviving rows and the creation trail.
  AND NOT EXISTS (
    SELECT 1 FROM "AuditLog" event
    WHERE event.entity IN ('LearningCohort', 'LearningMaterialMilestone')
      AND event."createdAt" <= t.next_at
      AND (event.action = 'LEARNING_COHORT_ACTIVATED'
        OR (event.action = 'LEARNING_MATERIAL_UPDATED' AND starts_with(event.details, '{"action":"release",')))
      AND (
        EXISTS (
          SELECT 1 FROM "LearningMaterialMilestone" milestone
          WHERE event.entity = 'LearningMaterialMilestone'
            AND milestone.id = event."entityId" AND milestone."programId" = t."programId"
        )
        OR EXISTS (
          SELECT 1 FROM "LearningCohort" cohort
          WHERE event.entity = 'LearningCohort'
            AND cohort.id = event."entityId" AND cohort."programId" = t."programId"
        )
        OR EXISTS (
          SELECT 1 FROM "AuditLog" created
          WHERE created.entity = event.entity AND created."entityId" = event."entityId"
            AND created.action IN ('LEARNING_COHORT_CREATED','LEARNING_MATERIAL_CREATED')
            AND starts_with(created.details, '{"programId":' || to_json(t."programId")::text || ',')
        )
      )
  )
GROUP BY t."programId";

UPDATE "Enrollment" enrollment
SET "legacyBookAccess" = true
FROM proven_ordinary_library_reopens reopened
WHERE enrollment."programId" = reopened."programId"
  AND enrollment."createdAt" < reopened.cutoff
  AND NOT enrollment."legacyBookAccess";

UPDATE "Book" book
SET "availableToLegacyStudents" = true
FROM proven_ordinary_library_reopens reopened
WHERE book."programId" = reopened."programId"
  AND book."createdAt" < reopened.cutoff
  AND NOT book."availableToLegacyStudents";

COMMIT;
