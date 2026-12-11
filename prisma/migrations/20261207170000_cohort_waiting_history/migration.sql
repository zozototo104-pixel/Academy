-- CreateTable
CREATE TABLE "LearningCohortWaitingHistory" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "LearningCohortWaitingHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LearningCohortWaitingHistory_cohortId_admissionId_key" ON "LearningCohortWaitingHistory"("cohortId", "admissionId");

-- CreateIndex
CREATE INDEX "LearningCohortWaitingHistory_admissionId_idx" ON "LearningCohortWaitingHistory"("admissionId");

-- AddForeignKey
ALTER TABLE "LearningCohortWaitingHistory" ADD CONSTRAINT "LearningCohortWaitingHistory_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningCohortWaitingHistory" ADD CONSTRAINT "LearningCohortWaitingHistory_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "LearningWaitingRegistration"("admissionId") ON DELETE CASCADE ON UPDATE CASCADE;
