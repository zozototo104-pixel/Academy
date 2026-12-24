-- Independent academic start: set at official cohort launch for a recovered
-- waiting enrollment whose original createdAt (registration date) must stay
-- untouched for audit. Null = academic start is createdAt (legacy/immediate).
ALTER TABLE "Enrollment" ADD COLUMN "academicStartedAt" TIMESTAMP(3);

-- Official admission<->enrollment link for recovery/launch proof.
ALTER TABLE "Enrollment" ADD COLUMN "admissionId" TEXT;
CREATE UNIQUE INDEX "Enrollment_admissionId_key" ON "Enrollment"("admissionId");
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_admissionId_fkey"
  FOREIGN KEY ("admissionId") REFERENCES "AdmissionApplication"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
