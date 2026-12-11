-- Additive private book handoffs; never part of the published Book curriculum.
CREATE TABLE "SupervisorBookSubmission" (
  "id" TEXT NOT NULL,
  "supervisorId" TEXT NOT NULL,
  "programId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "author" TEXT,
  "semester" INTEGER,
  "note" TEXT,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "storageProvider" TEXT,
  "storageKey" TEXT,
  "status" TEXT NOT NULL DEFAULT 'UPLOADING',
  "adminNote" TEXT,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupervisorBookSubmission_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupervisorBookSubmission_supervisorId_status_idx" ON "SupervisorBookSubmission"("supervisorId", "status");
CREATE INDEX "SupervisorBookSubmission_programId_status_createdAt_idx" ON "SupervisorBookSubmission"("programId", "status", "createdAt");
CREATE INDEX "SupervisorBookSubmission_status_createdAt_idx" ON "SupervisorBookSubmission"("status", "createdAt");
CREATE TABLE "SupervisorBookSubmissionChunk" (
  "submissionId" TEXT NOT NULL,
  "index" INTEGER NOT NULL,
  "chunk" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupervisorBookSubmissionChunk_pkey" PRIMARY KEY ("submissionId", "index"),
  CONSTRAINT "SupervisorBookSubmissionChunk_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "SupervisorBookSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
