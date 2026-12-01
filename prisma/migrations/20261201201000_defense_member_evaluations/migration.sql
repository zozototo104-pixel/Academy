-- Additive only. Historic sessions keep NULL policy; no marks or attendance inferred.
ALTER TABLE "DefenseSession" ADD COLUMN "evaluationPolicy" TEXT;
ALTER TABLE "DefenseScheduleDecision" ADD COLUMN "incidentId" TEXT, ADD COLUMN "incidentDisposition" TEXT;
CREATE UNIQUE INDEX "DefenseScheduleDecision_incidentId_key" ON "DefenseScheduleDecision"("incidentId");
CREATE TABLE "DefenseMemberEvaluation" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "userId" TEXT NOT NULL, "nameSnapshot" TEXT NOT NULL,
 "requestId" TEXT NOT NULL, "payloadHash" TEXT NOT NULL, "rubricVersion" TEXT NOT NULL, "criteria" JSONB NOT NULL,
 "score" INTEGER NOT NULL, "note" TEXT NOT NULL, "committeeRevision" INTEGER NOT NULL, "lifecycleRevision" INTEGER NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseMemberEvaluation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseMemberEvaluation_sessionId_userId_key" ON "DefenseMemberEvaluation"("sessionId","userId");
CREATE UNIQUE INDEX "DefenseMemberEvaluation_sessionId_requestId_key" ON "DefenseMemberEvaluation"("sessionId","requestId");
ALTER TABLE "DefenseMemberEvaluation" ADD CONSTRAINT "DefenseMemberEvaluation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "DefenseEvaluationApproval" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "requestId" TEXT NOT NULL, "payloadHash" TEXT NOT NULL,
 "rubricVersion" TEXT NOT NULL, "evaluationIds" JSONB NOT NULL, "score" INTEGER NOT NULL, "reason" TEXT NOT NULL,
 "actorId" TEXT NOT NULL, "actorName" TEXT NOT NULL, "committeeRevision" INTEGER NOT NULL, "lifecycleRevision" INTEGER NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseEvaluationApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseEvaluationApproval_sessionId_key" ON "DefenseEvaluationApproval"("sessionId");
ALTER TABLE "DefenseEvaluationApproval" ADD CONSTRAINT "DefenseEvaluationApproval_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
