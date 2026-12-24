-- Independent academic start: set at official cohort launch for a recovered
-- waiting enrollment whose original createdAt (registration date) must stay
-- untouched for audit. Null = academic start is createdAt (legacy/immediate).
ALTER TABLE "Enrollment" ADD COLUMN "academicStartedAt" TIMESTAMP(3);
