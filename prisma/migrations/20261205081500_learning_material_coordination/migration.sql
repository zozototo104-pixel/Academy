CREATE TYPE "LearningMaterialStatus" AS ENUM ('EXPECTED','RECEIVED','CONFIRMED');
CREATE TABLE "LearningMaterialMilestone" (
 "id" TEXT NOT NULL PRIMARY KEY,
 "programId" TEXT NOT NULL REFERENCES "ProgramLearningPlan"("programId") ON DELETE CASCADE ON UPDATE CASCADE,
 "title" TEXT NOT NULL,
 "semester" INTEGER NOT NULL CHECK ("semester" BETWEEN 1 AND 12),
 "dueAt" TIMESTAMP(3) NOT NULL,
 "status" "LearningMaterialStatus" NOT NULL DEFAULT 'EXPECTED',
 "bookId" TEXT REFERENCES "Book"("id") ON DELETE SET NULL ON UPDATE CASCADE,
 "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" >= 1),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "LearningMaterialMilestone_programId_dueAt_idx" ON "LearningMaterialMilestone"("programId","dueAt");
CREATE INDEX "LearningMaterialMilestone_bookId_idx" ON "LearningMaterialMilestone"("bookId");
