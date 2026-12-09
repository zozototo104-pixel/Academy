-- Additive. No payment, entitlement, historical invoice or balance is rewritten.
CREATE TABLE "LearningIndividualChangeUsage" (
    "userId" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LearningIndividualChangeUsage_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "LearningIndividualChangeUsage"
    ADD CONSTRAINT "LearningIndividualChangeUsage_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
