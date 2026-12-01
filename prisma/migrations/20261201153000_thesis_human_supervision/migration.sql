-- Explicit research-only grants; no existing supervision, grades or sessions are changed.
ALTER TABLE "ThesisSubmission" ADD COLUMN "researchReviewerId" TEXT,
 ADD COLUMN "researchReviewerAdmissionId" TEXT,
 ADD COLUMN "researchReviewerAssignedAt" TIMESTAMP(3),
 ADD COLUMN "planDelegateId" TEXT,
 ADD COLUMN "planDelegateGrantedAt" TIMESTAMP(3),
 ADD COLUMN "planDelegateAdmissionId" TEXT;
CREATE TABLE "ThesisSupervisionEntry" (
 "id" TEXT NOT NULL, "thesisId" TEXT NOT NULL, "planVersion" INTEGER NOT NULL, "fileVersion" INTEGER NOT NULL,
 "stage" TEXT NOT NULL, "kind" TEXT NOT NULL, "note" TEXT NOT NULL, "authorId" TEXT NOT NULL,
 "authorName" TEXT NOT NULL, "authorRole" TEXT NOT NULL, "visibleToStudent" BOOLEAN NOT NULL DEFAULT false,
 "proposedScore" DOUBLE PRECISION, "recommendation" TEXT, "proposedDate" TIMESTAMP(3),
 "proposedMode" TEXT, "proposedCommittee" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "ThesisSupervisionEntry_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ThesisSupervisionEntry_thesisId_createdAt_idx" ON "ThesisSupervisionEntry"("thesisId","createdAt");
ALTER TABLE "ThesisSupervisionEntry" ADD CONSTRAINT "ThesisSupervisionEntry_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "ThesisSubmission_researchReviewerId_idx" ON "ThesisSubmission"("researchReviewerId");
