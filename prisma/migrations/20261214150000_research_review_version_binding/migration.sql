-- AlterTable
ALTER TABLE "AcademicResearchReviewAssignment" ADD COLUMN     "reviewedFileKey" TEXT,
ADD COLUMN     "submissionRevision" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "AcademicResearchReviewAssignment_submissionId_submissionRev_idx" ON "AcademicResearchReviewAssignment"("submissionId", "submissionRevision", "status");

