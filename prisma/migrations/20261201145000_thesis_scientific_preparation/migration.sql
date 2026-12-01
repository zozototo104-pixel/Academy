-- Additive records; existing reports, academic decisions and scores stay unchanged.
CREATE TABLE "ThesisAnalysisAttempt" (
 "id" TEXT NOT NULL, "thesisId" TEXT NOT NULL, "fileVersion" INTEGER NOT NULL,
 "token" TEXT NOT NULL, "trigger" TEXT NOT NULL, "actorId" TEXT,
 "beforePhase" TEXT, "afterPhase" TEXT, "state" TEXT NOT NULL DEFAULT 'STARTED',
 "progress" JSONB, "failureCode" TEXT,
 "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "finishedAt" TIMESTAMP(3),
 CONSTRAINT "ThesisAnalysisAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ThesisAnalysisAttempt_token_key" ON "ThesisAnalysisAttempt"("token");
CREATE INDEX "ThesisAnalysisAttempt_thesisId_fileVersion_startedAt_idx" ON "ThesisAnalysisAttempt"("thesisId","fileVersion","startedAt");
ALTER TABLE "ThesisAnalysisAttempt" ADD CONSTRAINT "ThesisAnalysisAttempt_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "ThesisPreparationQuestion" (
 "id" TEXT NOT NULL, "thesisId" TEXT NOT NULL, "fileVersion" INTEGER NOT NULL,
 "generation" TEXT NOT NULL, "sourceKey" TEXT NOT NULL, "origin" TEXT NOT NULL,
 "question" TEXT NOT NULL, "focus" TEXT NOT NULL, "expectedDiscussion" TEXT, "evidence" JSONB,
 "status" TEXT NOT NULL DEFAULT 'DRAFT', "authorId" TEXT, "authorName" TEXT,
 "reviewedById" TEXT, "reviewedByName" TEXT, "reviewedAt" TIMESTAMP(3), "reviewNote" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ThesisPreparationQuestion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ThesisPreparationQuestion_thesisId_fileVersion_generation_sour_key" ON "ThesisPreparationQuestion"("thesisId","fileVersion","generation","sourceKey");
CREATE INDEX "ThesisPreparationQuestion_thesisId_fileVersion_createdAt_idx" ON "ThesisPreparationQuestion"("thesisId","fileVersion","createdAt");
ALTER TABLE "ThesisPreparationQuestion" ADD CONSTRAINT "ThesisPreparationQuestion_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
