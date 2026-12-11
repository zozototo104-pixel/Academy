CREATE TABLE "LearningLecturerAssignment" (
  "programId" TEXT NOT NULL REFERENCES "ProgramLearningPlan"("programId") ON DELETE CASCADE ON UPDATE CASCADE,
  "lecturerId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LearningLecturerAssignment_pkey" PRIMARY KEY ("programId","lecturerId")
);
CREATE INDEX "LearningLecturerAssignment_lecturerId_active_idx" ON "LearningLecturerAssignment"("lecturerId","active");
