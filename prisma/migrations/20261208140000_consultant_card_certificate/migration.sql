-- Consultant ID card (كارنيه مستشار) uploaded beside the accreditation
-- certificate. Additive nullable columns only; existing rows keep NULL.
ALTER TABLE "Certificate" ADD COLUMN "consultantCardFileKey" TEXT;
ALTER TABLE "Certificate" ADD COLUMN "consultantCardFileName" TEXT;
ALTER TABLE "Certificate" ADD COLUMN "consultantCardMime" TEXT;
ALTER TABLE "Certificate" ADD COLUMN "consultantCardUploadedAt" TIMESTAMP(3);
