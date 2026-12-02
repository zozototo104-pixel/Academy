-- Additive staging for bounded recording upload requests.
CREATE TABLE "DefenseRecordingUploadChunk" (
  "sessionId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "index" INTEGER NOT NULL,
  "actorId" TEXT NOT NULL,
  "manifestHash" TEXT NOT NULL,
  "partSha256" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DefenseRecordingUploadChunk_pkey" PRIMARY KEY ("sessionId","requestId","index")
);
CREATE INDEX "DefenseRecordingUploadChunk_sessionId_actorId_idx" ON "DefenseRecordingUploadChunk"("sessionId","actorId");
CREATE INDEX "DefenseRecordingUploadChunk_createdAt_idx" ON "DefenseRecordingUploadChunk"("createdAt");
ALTER TABLE "DefenseRecordingUploadChunk" ADD CONSTRAINT "DefenseRecordingUploadChunk_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
