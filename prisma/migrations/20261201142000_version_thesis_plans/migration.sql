-- Existing academic approvals, scores and files are not backfilled or altered.
ALTER TABLE "ThesisSubmission" ADD COLUMN "planVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ThesisReviewNote" ADD COLUMN "planVersion" INTEGER;
CREATE TABLE "ThesisPlanRevision" (
    "id" TEXT NOT NULL,
    "thesisId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "abstract" TEXT NOT NULL,
    "fileNote" TEXT,
    "titleRequestId" TEXT,
    "authorId" TEXT,
    "origin" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ThesisPlanRevision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ThesisPlanRevision_thesisId_version_key" ON "ThesisPlanRevision"("thesisId", "version");
ALTER TABLE "ThesisPlanRevision" ADD CONSTRAINT "ThesisPlanRevision_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
