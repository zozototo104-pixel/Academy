-- Additive planning metadata: no backfill and no changes to existing program behavior.
CREATE TYPE "ProgramTeachingMode" AS ENUM ('SELF_STUDY', 'HUMAN_LED', 'HYBRID');
CREATE TYPE "ProgramContentPolicy" AS ENUM ('PRELOADED', 'PROGRESSIVE', 'LECTURER_MATERIALS', 'MIXED');
CREATE TYPE "ProgramStartPolicy" AS ENUM ('IMMEDIATE', 'DATE', 'MINIMUM', 'MANUAL');
CREATE TYPE "ProgramLearningPlanStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED');
CREATE TABLE "ProgramLearningPlan" (
  "programId" TEXT NOT NULL,
  "supervisorId" TEXT NOT NULL,
  "teachingMode" "ProgramTeachingMode" NOT NULL DEFAULT 'SELF_STUDY',
  "contentPolicy" "ProgramContentPolicy" NOT NULL DEFAULT 'PRELOADED',
  "startPolicy" "ProgramStartPolicy" NOT NULL DEFAULT 'IMMEDIATE',
  "minimumStudents" INTEGER,
  "maximumStudents" INTEGER,
  "plannedStartAt" TIMESTAMP(3),
  "outline" TEXT NOT NULL DEFAULT '',
  "assessmentPlan" TEXT NOT NULL DEFAULT '',
  "status" "ProgramLearningPlanStatus" NOT NULL DEFAULT 'DRAFT',
  "revision" INTEGER NOT NULL DEFAULT 1,
  "approvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProgramLearningPlan_pkey" PRIMARY KEY ("programId"),
  CONSTRAINT "ProgramLearningPlan_min_check" CHECK ("minimumStudents" IS NULL OR "minimumStudents" >= 1),
  CONSTRAINT "ProgramLearningPlan_max_check" CHECK ("maximumStudents" IS NULL OR "maximumStudents" >= 1),
  CONSTRAINT "ProgramLearningPlan_capacity_check" CHECK ("minimumStudents" IS NULL OR "maximumStudents" IS NULL OR "minimumStudents" <= "maximumStudents"),
  CONSTRAINT "ProgramLearningPlan_start_check" CHECK (
    ("startPolicy" = 'MINIMUM' AND "minimumStudents" IS NOT NULL AND "plannedStartAt" IS NULL)
    OR ("startPolicy" = 'DATE' AND "plannedStartAt" IS NOT NULL AND "minimumStudents" IS NULL)
    OR ("startPolicy" IN ('IMMEDIATE', 'MANUAL') AND "minimumStudents" IS NULL AND "plannedStartAt" IS NULL)
  ),
  CONSTRAINT "ProgramLearningPlan_revision_check" CHECK ("revision" >= 1),
  CONSTRAINT "ProgramLearningPlan_approval_check" CHECK (("status" = 'APPROVED') = ("approvedAt" IS NOT NULL))
);
CREATE INDEX "ProgramLearningPlan_supervisorId_status_idx" ON "ProgramLearningPlan"("supervisorId", "status");
ALTER TABLE "ProgramLearningPlan" ADD CONSTRAINT "ProgramLearningPlan_programId_fkey" FOREIGN KEY ("programId") REFERENCES "Program"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProgramLearningPlan" ADD CONSTRAINT "ProgramLearningPlan_supervisorId_fkey" FOREIGN KEY ("supervisorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
