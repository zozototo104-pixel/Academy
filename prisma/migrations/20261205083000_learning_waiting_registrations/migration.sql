ALTER TABLE "ProgramLearningPlan" ADD COLUMN "deferredEnrollmentEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "LearningCohort" ADD COLUMN "activatedAt" TIMESTAMP(3);
ALTER TABLE "LearningCohort" ADD CONSTRAINT "LearningCohort_activation_check" CHECK ("activatedAt" IS NULL OR ("status" = 'SCHEDULE_APPROVED' AND "scheduledStartAt" IS NOT NULL AND "activatedAt" >= "scheduledStartAt"));
CREATE TABLE "LearningWaitingRegistration" (
  "admissionId" TEXT NOT NULL PRIMARY KEY REFERENCES "AdmissionApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "programId" TEXT NOT NULL REFERENCES "ProgramLearningPlan"("programId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "cohortId" TEXT REFERENCES "LearningCohort"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "activatedAt" TIMESTAMP(3),
  CONSTRAINT "LearningWaitingRegistration_activation_check" CHECK ("activatedAt" IS NULL OR ("cohortId" IS NOT NULL AND "activatedAt" >= "reservedAt"))
);
CREATE UNIQUE INDEX "LearningWaitingRegistration_userId_programId_key" ON "LearningWaitingRegistration"("userId","programId");
CREATE INDEX "LearningWaitingRegistration_programId_activatedAt_idx" ON "LearningWaitingRegistration"("programId","activatedAt");
CREATE INDEX "LearningWaitingRegistration_cohortId_activatedAt_idx" ON "LearningWaitingRegistration"("cohortId","activatedAt");
