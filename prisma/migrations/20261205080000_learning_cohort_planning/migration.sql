-- Cohort planning is opt-in and does not modify existing enrollment rows.
CREATE TYPE "LearningCohortStatus" AS ENUM ('COLLECTING', 'RECOMMENDED', 'SCHEDULE_APPROVED', 'CANCELLED');
CREATE TABLE "LearningCohort" (
  "id" TEXT NOT NULL,
  "programId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "planRevision" INTEGER NOT NULL,
  "startPolicy" "ProgramStartPolicy" NOT NULL,
  "minimumStudents" INTEGER,
  "maximumStudents" INTEGER,
  "plannedStartAt" TIMESTAMP(3),
  "scheduledStartAt" TIMESTAMP(3),
  "status" "LearningCohortStatus" NOT NULL DEFAULT 'COLLECTING',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LearningCohort_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LearningCohort_capacity_check" CHECK (("minimumStudents" IS NULL OR "minimumStudents" BETWEEN 1 AND 10000) AND ("maximumStudents" IS NULL OR "maximumStudents" BETWEEN 1 AND 10000) AND ("minimumStudents" IS NULL OR "maximumStudents" IS NULL OR "minimumStudents" <= "maximumStudents")),
  CONSTRAINT "LearningCohort_policy_check" CHECK (
    ("startPolicy" = 'MINIMUM' AND "minimumStudents" IS NOT NULL AND "plannedStartAt" IS NULL)
    OR ("startPolicy" = 'DATE' AND "plannedStartAt" IS NOT NULL AND "minimumStudents" IS NULL)
    OR ("startPolicy" IN ('IMMEDIATE', 'MANUAL') AND "minimumStudents" IS NULL AND "plannedStartAt" IS NULL)
  ),
  CONSTRAINT "LearningCohort_revision_check" CHECK ("revision" >= 1 AND "planRevision" >= 1),
  CONSTRAINT "LearningCohort_schedule_check" CHECK (("status" = 'COLLECTING' AND "scheduledStartAt" IS NULL) OR ("status" IN ('RECOMMENDED', 'SCHEDULE_APPROVED') AND "scheduledStartAt" IS NOT NULL) OR "status" = 'CANCELLED')
);
CREATE UNIQUE INDEX "LearningCohort_programId_title_key" ON "LearningCohort"("programId", "title");
CREATE INDEX "LearningCohort_programId_status_idx" ON "LearningCohort"("programId", "status");
ALTER TABLE "LearningCohort" ADD CONSTRAINT "LearningCohort_programId_fkey" FOREIGN KEY ("programId") REFERENCES "ProgramLearningPlan"("programId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "LearningCohortMember" (
  "id" TEXT NOT NULL,
  "cohortId" TEXT NOT NULL,
  "enrollmentId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "releasedAt" TIMESTAMP(3),
  CONSTRAINT "LearningCohortMember_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LearningCohortMember_cohortId_enrollmentId_key" ON "LearningCohortMember"("cohortId", "enrollmentId");
CREATE INDEX "LearningCohortMember_enrollmentId_idx" ON "LearningCohortMember"("enrollmentId");
-- A registration may belong to only one live roster at a time.
CREATE UNIQUE INDEX "LearningCohortMember_current_enrollment_key" ON "LearningCohortMember"("enrollmentId") WHERE "releasedAt" IS NULL;
ALTER TABLE "LearningCohortMember" ADD CONSTRAINT "LearningCohortMember_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LearningCohortMember" ADD CONSTRAINT "LearningCohortMember_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
