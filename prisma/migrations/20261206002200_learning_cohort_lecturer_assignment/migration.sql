CREATE TABLE "LearningCohortLecturerAssignment" (
  "cohortId" TEXT NOT NULL,
  "lecturerId" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LearningCohortLecturerAssignment_pkey" PRIMARY KEY ("cohortId","lecturerId"),
  CONSTRAINT "LearningCohortLecturerAssignment_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LearningCohortLecturerAssignment_lecturerId_fkey" FOREIGN KEY ("lecturerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "LearningCohortLecturerAssignment_lecturerId_active_idx" ON "LearningCohortLecturerAssignment"("lecturerId","active");
