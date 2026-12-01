-- Additive only. Do not infer historical session identities, committee accounts,
-- attendance, grades, or invitations from free-text committee names.
CREATE TABLE "DefenseSession" (
 "id" TEXT NOT NULL,
 "thesisId" TEXT NOT NULL,
 "admissionId" TEXT,
 "fileVersion" INTEGER NOT NULL,
 "planVersion" INTEGER NOT NULL,
 "attempt" INTEGER NOT NULL,
 "title" TEXT NOT NULL,
 "scheduledAt" TIMESTAMP(3) NOT NULL,
 "mode" TEXT NOT NULL,
 "meetingUrl" TEXT,
 "location" TEXT,
 "reportGeneration" TEXT,
 "state" TEXT NOT NULL DEFAULT 'SCHEDULED',
 "committeeRevision" INTEGER NOT NULL DEFAULT 0,
 "chairUserId" TEXT,
 "quorum" INTEGER,
 "configuredAt" TIMESTAMP(3),
 "createdById" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "DefenseSession_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "DefenseCommitteeMember" (
 "id" TEXT NOT NULL,
 "sessionId" TEXT NOT NULL,
 "userId" TEXT NOT NULL,
 "nameSnapshot" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseCommitteeMember_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseSession_thesisId_attempt_key" ON "DefenseSession"("thesisId","attempt");
CREATE INDEX "DefenseSession_thesisId_state_idx" ON "DefenseSession"("thesisId","state");
CREATE UNIQUE INDEX "DefenseCommitteeMember_sessionId_userId_key" ON "DefenseCommitteeMember"("sessionId","userId");
CREATE INDEX "DefenseCommitteeMember_userId_sessionId_idx" ON "DefenseCommitteeMember"("userId","sessionId");
ALTER TABLE "DefenseSession" ADD CONSTRAINT "DefenseSession_thesisId_fkey" FOREIGN KEY ("thesisId") REFERENCES "ThesisSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DefenseCommitteeMember" ADD CONSTRAINT "DefenseCommitteeMember_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DefenseCommitteeMember" ADD CONSTRAINT "DefenseCommitteeMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
