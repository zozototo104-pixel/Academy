-- Additive. Do not associate old recordings or minutes with an inferred attempt.
CREATE TABLE "DefenseSessionArchive" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "requestId" TEXT NOT NULL,
 "kind" TEXT NOT NULL, "payloadHash" TEXT NOT NULL, "text" TEXT, "metadata" JSONB,
 "storageKey" TEXT, "storageProvider" TEXT, "mimeType" TEXT, "size" INTEGER,
 "committeeRevision" INTEGER NOT NULL, "lifecycleRevision" INTEGER NOT NULL,
 "createdById" TEXT NOT NULL, "createdByName" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseSessionArchive_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseSessionArchive_storageKey_key" ON "DefenseSessionArchive"("storageKey");
CREATE UNIQUE INDEX "DefenseSessionArchive_sessionId_requestId_key" ON "DefenseSessionArchive"("sessionId","requestId");
CREATE INDEX "DefenseSessionArchive_sessionId_createdAt_idx" ON "DefenseSessionArchive"("sessionId","createdAt");
ALTER TABLE "DefenseSessionArchive" ADD CONSTRAINT "DefenseSessionArchive_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
