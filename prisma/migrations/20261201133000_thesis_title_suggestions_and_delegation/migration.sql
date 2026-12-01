-- Existing supervisors receive no implicit title approval authority.
ALTER TABLE "AdmissionApplication" ADD COLUMN "titleApprovalSupervisorId" TEXT,
ADD COLUMN "titleApprovalGrantedAt" TIMESTAMP(3);
CREATE TABLE "ThesisTitleSuggestion" (
  "id" TEXT NOT NULL,
  "admissionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "programId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "rationale" TEXT NOT NULL,
  "proposedById" TEXT NOT NULL,
  "proposedByName" TEXT NOT NULL,
  "proposedByRole" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OFFERED',
  "acceptedRequestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ThesisTitleSuggestion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ThesisTitleSuggestion_admissionId_status_createdAt_idx" ON "ThesisTitleSuggestion"("admissionId", "status", "createdAt");
ALTER TABLE "ThesisTitleSuggestion" ADD CONSTRAINT "ThesisTitleSuggestion_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "AdmissionApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
