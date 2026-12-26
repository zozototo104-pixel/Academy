CREATE TABLE "CampusDirectorRecommendation" (
  "id" TEXT NOT NULL,
  "bookingId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "programId" TEXT,
  "caseId" TEXT NOT NULL,
  "caseType" TEXT NOT NULL,
  "caseDecidedAt" TIMESTAMP(3) NOT NULL,
  "authorId" TEXT NOT NULL,
  "approverId" TEXT NOT NULL,
  "rationale" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampusDirectorRecommendation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampusDirectorRecommendation_separation" CHECK ("authorId" <> "approverId"),
  CONSTRAINT "CampusDirectorRecommendation_status" CHECK (
    ("status" = 'PENDING' AND "decidedAt" IS NULL)
    OR ("status" IN ('APPROVED_NOT_EXECUTED','REJECTED') AND "decidedAt" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "CampusDirectorRecommendation_bookingId_key" ON "CampusDirectorRecommendation"("bookingId");
CREATE INDEX "CampusDirectorRecommendation_approverId_status_createdAt_idx" ON "CampusDirectorRecommendation"("approverId","status","createdAt");
CREATE INDEX "CampusDirectorRecommendation_ownerId_createdAt_idx" ON "CampusDirectorRecommendation"("ownerId","createdAt");
