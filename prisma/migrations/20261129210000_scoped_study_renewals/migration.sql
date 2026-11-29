ALTER TABLE "Enrollment" ADD COLUMN "renewedUntil" TIMESTAMP(3);
ALTER TABLE "ProgramExtensionRequest" ADD COLUMN "semester" INTEGER,
    ADD COLUMN "validUntil" TIMESTAMP(3);
