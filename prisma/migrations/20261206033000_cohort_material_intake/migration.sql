-- Optional handoff only; existing milestones, assignments and books are untouched.
CREATE TABLE "LearningMaterialIntake" (
  "materialId" TEXT PRIMARY KEY CONSTRAINT "LearningMaterialIntake_materialId_fkey" REFERENCES "LearningMaterialMilestone"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "cohortId" TEXT NOT NULL,
  "lecturerId" TEXT NOT NULL,
  "assignmentRevision" INTEGER NOT NULL CHECK ("assignmentRevision">0),
  "sourceBookId" TEXT CONSTRAINT "LearningMaterialIntake_sourceBookId_fkey" REFERENCES "Book"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LearningMaterialIntake_cohortId_lecturerId_fkey" FOREIGN KEY ("cohortId","lecturerId") REFERENCES "LearningCohortLecturerAssignment"("cohortId","lecturerId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "LearningMaterialIntake_lecturerId_active_idx" ON "LearningMaterialIntake"("lecturerId","active");
