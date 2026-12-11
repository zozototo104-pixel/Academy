-- Existing rows remain title/capacity proposals. Retain the original per-cohort pending slot.
ALTER TABLE "LearningCohortAmendment"
  ADD COLUMN "lecturerId" TEXT,
  ADD COLUMN "lecturerName" TEXT,
  ADD COLUMN "baseAssignmentRevision" INTEGER,
  ADD CONSTRAINT "cohort_lecturer_amendment_shape" CHECK (
    ("lecturerId" IS NULL AND "lecturerName" IS NULL AND "baseAssignmentRevision" IS NULL)
    OR ("lecturerId" IS NOT NULL AND "lecturerName" IS NOT NULL AND "baseAssignmentRevision" IS NOT NULL AND "baseAssignmentRevision" >= 0)
  );
