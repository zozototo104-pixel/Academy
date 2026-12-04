-- New observations only; never infer historical presence or absence.
CREATE TABLE "DefenseConnectionSpan" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "peerId" TEXT NOT NULL,
 "userId" TEXT, "guestInviteId" TEXT, "role" TEXT NOT NULL, "nameSnapshot" TEXT NOT NULL,
 "committeeRevision" INTEGER NOT NULL, "joinedAt" TIMESTAMP(3) NOT NULL,
 "lastSeenAt" TIMESTAMP(3) NOT NULL, "endedAt" TIMESTAMP(3), "closeReason" TEXT,
 CONSTRAINT "DefenseConnectionSpan_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DefenseConnectionSpan_sessionId_peerId_endedAt_idx" ON "DefenseConnectionSpan"("sessionId","peerId","endedAt");
CREATE INDEX "DefenseConnectionSpan_sessionId_joinedAt_idx" ON "DefenseConnectionSpan"("sessionId","joinedAt");
ALTER TABLE "DefenseConnectionSpan" ADD CONSTRAINT "DefenseConnectionSpan_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "DefenseIncident" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "requestId" TEXT NOT NULL, "kind" TEXT NOT NULL,
 "studentPresence" TEXT NOT NULL, "memberUserIds" JSONB NOT NULL, "reason" TEXT NOT NULL,
 "committeeRevision" INTEGER NOT NULL, "lifecycleRevision" INTEGER NOT NULL,
 "recordedById" TEXT NOT NULL, "recordedByName" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseIncident_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseIncident_sessionId_requestId_key" ON "DefenseIncident"("sessionId","requestId");
CREATE INDEX "DefenseIncident_sessionId_createdAt_idx" ON "DefenseIncident"("sessionId","createdAt");
ALTER TABLE "DefenseIncident" ADD CONSTRAINT "DefenseIncident_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
