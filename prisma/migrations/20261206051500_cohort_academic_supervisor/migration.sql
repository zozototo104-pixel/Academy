-- Additive only: existing program supervisors and all cohort revisions remain untouched.
CREATE TABLE "LearningCohortSupervision" (
  "cohortId" TEXT NOT NULL,
  "supervisorId" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "LearningCohortSupervision_pkey" PRIMARY KEY ("cohortId"),
  CONSTRAINT "LearningCohortSupervision_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LearningCohortSupervision_supervisorId_fkey" FOREIGN KEY ("supervisorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LearningCohortSupervision_supervisorId_idx" ON "LearningCohortSupervision"("supervisorId");
