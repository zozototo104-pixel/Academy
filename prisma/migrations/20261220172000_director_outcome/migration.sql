ALTER TABLE "CampusDirectorRecommendation"
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "executionRef" TEXT,
  ADD COLUMN "executedAt" TIMESTAMP(3),
  ADD COLUMN "executedById" TEXT,
  ADD COLUMN "verifiedAt" TIMESTAMP(3),
  DROP CONSTRAINT "CampusDirectorRecommendation_status",
  ADD CONSTRAINT "CampusDirectorRecommendation_status" CHECK (
    ("status" = 'PENDING' AND "decidedAt" IS NULL) OR
    ("status" IN ('APPROVED_NOT_EXECUTED','REJECTED','EXECUTED') AND "decidedAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "CampusDirectorRecommendation_evidence" CHECK (
    ("status" = 'EXECUTED' AND "executionRef" IS NOT NULL AND "executedById" IS NOT NULL
      AND "executedAt" IS NOT NULL AND "verifiedAt" IS NOT NULL AND "executedAt" > "decidedAt"
      AND "verifiedAt" >= "executedAt" AND "executedById" <> "authorId") OR
    ("status" <> 'EXECUTED' AND "executionRef" IS NULL AND "executedById" IS NULL
      AND "executedAt" IS NULL AND "verifiedAt" IS NULL)
  );
CREATE UNIQUE INDEX "CampusDirectorRecommendation_executionRef_key" ON "CampusDirectorRecommendation"("executionRef");
