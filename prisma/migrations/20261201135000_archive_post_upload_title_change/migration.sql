-- Additive archive metadata and scoped request/upload generation. Existing
-- research, files, scores, title decisions and upload chunks are unchanged.
ALTER TABLE "ThesisSubmission" ADD COLUMN "titleRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ThesisFileVersion" ADD COLUMN "archivedTitle" TEXT,
ADD COLUMN "archivedAbstract" TEXT,
ADD COLUMN "titleChangeRequestId" TEXT,
ADD COLUMN "researchSnapshot" JSONB;
ALTER TABLE "ThesisTopicRequest" ADD COLUMN "changeFromThesisId" TEXT,
ADD COLUMN "changeFromFileVersion" INTEGER,
ADD COLUMN "changeFromTitle" TEXT;
ALTER TABLE "ThesisUploadChunk" ADD COLUMN "fileVersion" INTEGER;
