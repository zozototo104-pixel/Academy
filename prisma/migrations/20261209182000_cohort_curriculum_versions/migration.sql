-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "cohortCurriculumVersionId" TEXT;

-- AlterTable
ALTER TABLE "Enrollment" ADD COLUMN     "cohortCurriculumVersionId" TEXT;

-- AlterTable
ALTER TABLE "ProgramAssignment" ADD COLUMN     "cohortCurriculumVersionId" TEXT;

-- CreateTable
CREATE TABLE "CohortCurriculumVersion" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "planRevision" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),

    CONSTRAINT "CohortCurriculumVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CohortCurriculumVersion_cohortId_planRevision_idx" ON "CohortCurriculumVersion"("cohortId", "planRevision");

-- CreateIndex
CREATE UNIQUE INDEX "CohortCurriculumVersion_cohortId_revision_key" ON "CohortCurriculumVersion"("cohortId", "revision");

-- CreateIndex
CREATE INDEX "Unit_cohortCurriculumVersionId_idx" ON "Unit"("cohortCurriculumVersionId");

-- CreateIndex
CREATE INDEX "Enrollment_cohortCurriculumVersionId_idx" ON "Enrollment"("cohortCurriculumVersionId");

-- CreateIndex
CREATE INDEX "ProgramAssignment_cohortCurriculumVersionId_idx" ON "ProgramAssignment"("cohortCurriculumVersionId");

-- AddForeignKey
ALTER TABLE "CohortCurriculumVersion" ADD CONSTRAINT "CohortCurriculumVersion_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Unit" ADD CONSTRAINT "Unit_cohortCurriculumVersionId_fkey" FOREIGN KEY ("cohortCurriculumVersionId") REFERENCES "CohortCurriculumVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_cohortCurriculumVersionId_fkey" FOREIGN KEY ("cohortCurriculumVersionId") REFERENCES "CohortCurriculumVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProgramAssignment" ADD CONSTRAINT "ProgramAssignment_cohortCurriculumVersionId_fkey" FOREIGN KEY ("cohortCurriculumVersionId") REFERENCES "CohortCurriculumVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

