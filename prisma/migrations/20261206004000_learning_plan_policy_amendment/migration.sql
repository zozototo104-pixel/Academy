-- Additive and empty at installation; no changes to historical plans or enrollments.
CREATE TABLE "LearningPlanPolicyAmendment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "programId" TEXT NOT NULL REFERENCES "ProgramLearningPlan" ("programId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "pendingSlot" TEXT, "baseRevision" INTEGER NOT NULL,
  "previousTeachingMode" "ProgramTeachingMode" NOT NULL, "previousContentPolicy" "ProgramContentPolicy" NOT NULL,
  "teachingMode" "ProgramTeachingMode" NOT NULL, "contentPolicy" "ProgramContentPolicy" NOT NULL,
  "proposedById" TEXT NOT NULL, "proposedByName" TEXT NOT NULL, "reason" TEXT NOT NULL,
  "status" "CohortAmendmentStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById" TEXT, "decidedByName" TEXT, "decisionReason" TEXT, "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "plan_policy_pending_state" CHECK (
    ("status" = 'PENDING' AND "pendingSlot" IS NOT NULL AND "pendingSlot" = "programId" AND "decidedAt" IS NULL) OR
    ("status" <> 'PENDING' AND "pendingSlot" IS NULL AND "decidedAt" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "LearningPlanPolicyAmendment_pendingSlot_key" ON "LearningPlanPolicyAmendment"("pendingSlot");
CREATE INDEX "LearningPlanPolicyAmendment_programId_createdAt_idx" ON "LearningPlanPolicyAmendment"("programId", "createdAt");
