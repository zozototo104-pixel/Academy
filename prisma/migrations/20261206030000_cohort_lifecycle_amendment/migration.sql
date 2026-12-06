-- Preserve historical rows; the existing unique pending slot covers every proposal kind.
ALTER TABLE "LearningCohortAmendment"
  ADD COLUMN "lifecycleChange" TEXT,
  ADD COLUMN "previousCohortStatus" "LearningCohortStatus",
  ADD COLUMN "previousScheduledStartAt" TIMESTAMP(3),
  ADD CONSTRAINT "cohort_lifecycle_amendment_shape" CHECK (
    ("lifecycleChange" IS NULL AND "previousCohortStatus" IS NULL AND "previousScheduledStartAt" IS NULL)
    OR ("lifecycleChange" IS NOT NULL AND "lifecycleChange" IN ('POSTPONE','CANCEL') AND "lecturerId" IS NULL
      AND "previousCohortStatus" IS NOT NULL AND "previousCohortStatus" <> 'CANCELLED'
      AND ("lifecycleChange" <> 'POSTPONE' OR ("previousCohortStatus" IN ('RECOMMENDED','SCHEDULE_APPROVED') AND "previousScheduledStartAt" IS NOT NULL)))
  );
