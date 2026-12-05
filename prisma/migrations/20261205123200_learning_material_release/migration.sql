ALTER TABLE "LearningMaterialMilestone"
  ADD COLUMN "releasedAt" TIMESTAMP(3),
  ADD COLUMN "releaseCohortId" TEXT REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "LearningMaterialMilestone_releaseCohortId_idx" ON "LearningMaterialMilestone"("releaseCohortId");

-- This is a study-access policy. Closing deferred intake must not publish books.
ALTER TABLE "ProgramLearningPlan" ADD COLUMN "progressiveMaterialsEnabled" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ProgramLearningPlan" SET "progressiveMaterialsEnabled" = true
WHERE "deferredEnrollmentEnabled" AND "teachingMode" IN ('HUMAN_LED','HYBRID')
  AND "contentPolicy" IN ('PROGRESSIVE','LECTURER_MATERIALS','MIXED');
