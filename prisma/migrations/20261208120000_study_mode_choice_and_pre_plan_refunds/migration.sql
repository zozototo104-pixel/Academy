-- Additive migration: explicit student study-mode choice on admissions/enrollments,
-- waiting release preservation on free switch to AI self-study, and optional cohortId
-- on LearningCohortRefundRequest so pre-plan/pre-cohort human-path students can refund
-- without creating fake plans or fake cohorts.
-- Zero destructive changes; legacy rows stay NULL without guessing historical intent.

ALTER TABLE "AdmissionApplication"
  ADD COLUMN IF NOT EXISTS "studyModeChoice" TEXT,
  ADD COLUMN IF NOT EXISTS "initialStudyModeChoice" TEXT,
  ADD COLUMN IF NOT EXISTS "studyModeSwitchedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "studyModeSwitchReason" TEXT;

CREATE INDEX IF NOT EXISTS "AdmissionApplication_programId_studyModeChoice_idx"
  ON "AdmissionApplication"("programId", "studyModeChoice");

ALTER TABLE "Enrollment"
  ADD COLUMN IF NOT EXISTS "studyMode" TEXT;

ALTER TABLE "LearningWaitingRegistration"
  ADD COLUMN IF NOT EXISTS "releasedAt" TIMESTAMP(3);

ALTER TABLE "LearningCohortRefundRequest"
  ALTER COLUMN "cohortId" DROP NOT NULL;
