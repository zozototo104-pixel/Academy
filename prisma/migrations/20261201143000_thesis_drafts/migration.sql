-- Optional draft files are separate from all final research and grading fields.
CREATE TABLE "ThesisDraft" (
  "id" TEXT NOT NULL, "thesisId" TEXT NOT NULL, "uploadId" TEXT NOT NULL,
  "version" INTEGER NOT NULL, "planVersion" INTEGER NOT NULL, "titleRevision" INTEGER NOT NULL,
  "title" TEXT NOT NULL, "storageKey" TEXT NOT NULL, "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL, "size" INTEGER NOT NULL, "studentNote" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "reviewNote" TEXT, "reviewerId" TEXT,
  "reviewerName" TEXT, "reviewedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ThesisDraft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ThesisDraft_thesisId_uploadId_key" ON "ThesisDraft"("thesisId", "uploadId");
CREATE UNIQUE INDEX "ThesisDraft_thesisId_version_key" ON "ThesisDraft"("thesisId", "version");
CREATE INDEX "ThesisDraft_storageKey_idx" ON "ThesisDraft"("storageKey");
ALTER TABLE "ThesisDraft" ADD CONSTRAINT "ThesisDraft_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "ThesisDraftChunk" (
  "id" TEXT NOT NULL, "thesisId" TEXT NOT NULL, "uploadId" TEXT NOT NULL,
  "index" INTEGER NOT NULL, "total" INTEGER NOT NULL, "planVersion" INTEGER NOT NULL,
  "titleRevision" INTEGER NOT NULL, "data" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ThesisDraftChunk_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ThesisDraftChunk_thesisId_uploadId_index_key" ON "ThesisDraftChunk"("thesisId", "uploadId", "index");
CREATE INDEX "ThesisDraftChunk_thesisId_createdAt_idx" ON "ThesisDraftChunk"("thesisId", "createdAt");
ALTER TABLE "ThesisDraftChunk" ADD CONSTRAINT "ThesisDraftChunk_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
