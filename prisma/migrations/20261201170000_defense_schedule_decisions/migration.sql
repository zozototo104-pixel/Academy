-- No historic fee associations or decisions are inferred.
ALTER TABLE "DefenseSession" ADD COLUMN "feeTransactionId" TEXT, ADD COLUMN "agentMemberSnapshot" TEXT, ADD COLUMN "closedAt" TIMESTAMP(3);
ALTER TABLE "RevenueShareTransaction" ADD COLUMN "defenseThesisId" TEXT;
CREATE UNIQUE INDEX "RevenueShareTransaction_defenseThesisId_key" ON "RevenueShareTransaction"("defenseThesisId");
CREATE TABLE "DefenseScheduleDecision" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "requestId" TEXT NOT NULL, "action" TEXT NOT NULL,
 "payloadHash" TEXT NOT NULL, "reason" TEXT NOT NULL, "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL,
 "previousState" TEXT NOT NULL, "newSessionId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseScheduleDecision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseScheduleDecision_sessionId_requestId_key" ON "DefenseScheduleDecision"("sessionId","requestId");
CREATE INDEX "DefenseScheduleDecision_sessionId_createdAt_idx" ON "DefenseScheduleDecision"("sessionId","createdAt");
ALTER TABLE "DefenseScheduleDecision" ADD CONSTRAINT "DefenseScheduleDecision_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
