CREATE TYPE "CohortAmendmentStatus" AS ENUM ('PENDING','APPROVED','RETURNED','REJECTED');

CREATE TABLE "LearningCohortAmendment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "cohortId" TEXT NOT NULL REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "pendingSlot" TEXT,
  "baseCohortRevision" INTEGER NOT NULL, "basePlanRevision" INTEGER NOT NULL,
  "previousTitle" TEXT NOT NULL, "previousMinimum" INTEGER, "previousMaximum" INTEGER,
  "title" TEXT NOT NULL, "minimumStudents" INTEGER, "maximumStudents" INTEGER,
  "proposedById" TEXT NOT NULL, "proposedByName" TEXT NOT NULL, "reason" TEXT NOT NULL,
  "status" "CohortAmendmentStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById" TEXT, "decidedByName" TEXT, "decisionReason" TEXT, "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "learning_cohort_amendment_pending_state" CHECK (
    ("status"='PENDING' AND "pendingSlot" IS NOT NULL AND "pendingSlot"="cohortId" AND "decidedAt" IS NULL) OR
    ("status"<>'PENDING' AND "pendingSlot" IS NULL AND "decidedAt" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "LearningCohortAmendment_pendingSlot_key" ON "LearningCohortAmendment"("pendingSlot");
CREATE INDEX "LearningCohortAmendment_cohortId_createdAt_idx" ON "LearningCohortAmendment"("cohortId","createdAt");
