-- AlterTable
ALTER TABLE "ThesisSubmission" ADD COLUMN     "defenseAttendance" TEXT,
ADD COLUMN     "defenseLocation" TEXT,
ADD COLUMN     "defenseMode" TEXT NOT NULL DEFAULT 'ACADEMY',
ADD COLUMN     "fileUploadedAt" TIMESTAMP(3),
ADD COLUMN     "fileVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "revisionRequestedVersion" INTEGER,
ADD COLUMN     "supervisorReadyVersion" INTEGER,
ADD COLUMN     "writtenScore" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "ThesisFileVersion" (
    "id" TEXT NOT NULL,
    "thesisId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fileName" TEXT,
    "storageKey" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "extractionStatus" TEXT,
    "digest" JSONB,

    CONSTRAINT "ThesisFileVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ThesisFileVersion_storageKey_idx" ON "ThesisFileVersion"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "ThesisFileVersion_thesisId_version_key" ON "ThesisFileVersion"("thesisId", "version");

-- AddForeignKey
ALTER TABLE "ThesisFileVersion" ADD CONSTRAINT "ThesisFileVersion_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;


UPDATE "ThesisSubmission" SET "fileVersion" = 1 WHERE "fileStorageKey" IS NOT NULL;
-- Preserve previously approved calculations at migration time.
UPDATE "ThesisSubmission" SET "writtenScore" = COALESCE("aiScore", "resultScore")
WHERE "status" = 'RESULT_APPROVED' AND "resultScore" IS NOT NULL;
