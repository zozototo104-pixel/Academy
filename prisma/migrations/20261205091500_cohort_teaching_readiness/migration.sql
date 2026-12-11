CREATE TABLE "LearningCohortTeachingReadiness" (
  "cohortId" TEXT NOT NULL PRIMARY KEY REFERENCES "LearningCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "cohortRevision" INTEGER NOT NULL CHECK ("cohortRevision" >= 1),
  "planRevision" INTEGER NOT NULL CHECK ("planRevision" >= 1),
  "sessionId" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "recommendedById" TEXT NOT NULL,
  "recommendedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  "revision" INTEGER NOT NULL DEFAULT 1 CHECK ("revision" >= 1),
  CONSTRAINT "LearningCohortTeachingReadiness_approval_check" CHECK (("approvedById" IS NULL) = ("approvedAt" IS NULL))
);
