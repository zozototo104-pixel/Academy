-- Private staged human unit packages. No existing curriculum or grade rows change.
CREATE TABLE "CohortManualUnitDraft" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "planRevision" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CohortManualUnitDraft_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CohortManualUnitDraft_cohortId_status_idx" ON "CohortManualUnitDraft"("cohortId", "status");
CREATE INDEX "CohortManualUnitDraft_cohortId_planRevision_idx" ON "CohortManualUnitDraft"("cohortId", "planRevision");
ALTER TABLE "CohortManualUnitDraft" ADD CONSTRAINT "CohortManualUnitDraft_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
