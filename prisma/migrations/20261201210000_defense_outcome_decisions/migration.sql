-- No historical outcomes inferred; existing marks and certificates untouched.
CREATE TABLE "DefenseOutcomeDecision" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "phase" TEXT NOT NULL, "kind" TEXT NOT NULL,
 "requestId" TEXT NOT NULL, "payloadHash" TEXT NOT NULL, "fileVersion" INTEGER NOT NULL, "planVersion" INTEGER NOT NULL,
 "committeeRevision" INTEGER NOT NULL, "lifecycleRevision" INTEGER NOT NULL, "defenseScore" DOUBLE PRECISION NOT NULL,
 "writtenScore" DOUBLE PRECISION, "evaluationApprovalId" TEXT NOT NULL, "reason" TEXT NOT NULL,
 "studentInstructions" TEXT NOT NULL, "attendanceSnapshot" TEXT, "minutesSnapshot" TEXT, "newSessionId" TEXT,
 "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseOutcomeDecision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseOutcomeDecision_sessionId_phase_key" ON "DefenseOutcomeDecision"("sessionId","phase");
CREATE UNIQUE INDEX "DefenseOutcomeDecision_sessionId_requestId_key" ON "DefenseOutcomeDecision"("sessionId","requestId");
ALTER TABLE "DefenseOutcomeDecision" ADD CONSTRAINT "DefenseOutcomeDecision_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
