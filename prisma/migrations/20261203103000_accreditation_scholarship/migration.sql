-- Accreditation grants: a ScholarshipDefinition can target accreditation
-- types, and operations/links can target an AgentApplication instead of
-- an admission. Existing rows keep their values; the widened columns
-- become nullable for the new accreditation rows.
ALTER TABLE "ScholarshipDefinition" ADD COLUMN "accreditationTypes" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "ScholarshipGrantOperation" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantOperation" ALTER COLUMN "admissionId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantOperation" ALTER COLUMN "programId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantOperation" ADD COLUMN "agentId" TEXT;
ALTER TABLE "ScholarshipGrantOperation" ADD COLUMN "accreditationType" TEXT;
CREATE INDEX "ScholarshipGrantOperation_agentId_idx" ON "ScholarshipGrantOperation"("agentId");
ALTER TABLE "ScholarshipGrantLink" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantLink" ALTER COLUMN "admissionId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantLink" ALTER COLUMN "programId" DROP NOT NULL;
ALTER TABLE "ScholarshipGrantLink" ADD COLUMN "agentId" TEXT;
ALTER TABLE "ScholarshipGrantLink" ADD COLUMN "accreditationType" TEXT;
CREATE INDEX "ScholarshipGrantLink_agentId_idx" ON "ScholarshipGrantLink"("agentId");
