-- Existing titles stay voluntary. No historical decision is rewritten.
ALTER TABLE "ThesisTopicRequest" ADD COLUMN "mandatoryPolicyRef" TEXT,
ADD COLUMN "mandatoryRevokedAt" TIMESTAMP(3),
ADD COLUMN "mandatoryRevokedById" TEXT,
ADD COLUMN "mandatoryRevocationReason" TEXT;
