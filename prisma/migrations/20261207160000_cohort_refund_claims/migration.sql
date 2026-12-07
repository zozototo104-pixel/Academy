-- CreateTable
CREATE TABLE "LearningCohortRefundRequest" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enrollmentId" TEXT,
    "admissionId" TEXT,
    "dueCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "dueBy" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "reason" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "zeroClaimKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearningCohortRefundRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningCohortRefundPaymentClaim" (
    "id" TEXT NOT NULL,
    "refundRequestId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningCohortRefundPaymentClaim_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LearningCohortRefundRequest_zeroClaimKey_key" ON "LearningCohortRefundRequest"("zeroClaimKey");

-- CreateIndex
CREATE INDEX "LearningCohortRefundRequest_cohortId_createdAt_idx" ON "LearningCohortRefundRequest"("cohortId", "createdAt");

-- CreateIndex
CREATE INDEX "LearningCohortRefundRequest_userId_programId_idx" ON "LearningCohortRefundRequest"("userId", "programId");

-- CreateIndex
CREATE INDEX "LearningCohortRefundRequest_enrollmentId_idx" ON "LearningCohortRefundRequest"("enrollmentId");

-- CreateIndex
CREATE INDEX "LearningCohortRefundRequest_admissionId_idx" ON "LearningCohortRefundRequest"("admissionId");

-- CreateIndex
CREATE UNIQUE INDEX "LearningCohortRefundPaymentClaim_paymentId_key" ON "LearningCohortRefundPaymentClaim"("paymentId");

-- CreateIndex
CREATE INDEX "LearningCohortRefundPaymentClaim_refundRequestId_idx" ON "LearningCohortRefundPaymentClaim"("refundRequestId");

-- AddForeignKey
ALTER TABLE "LearningCohortRefundRequest" ADD CONSTRAINT "LearningCohortRefundRequest_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "LearningCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningCohortRefundPaymentClaim" ADD CONSTRAINT "LearningCohortRefundPaymentClaim_refundRequestId_fkey" FOREIGN KEY ("refundRequestId") REFERENCES "LearningCohortRefundRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningCohortRefundPaymentClaim" ADD CONSTRAINT "LearningCohortRefundPaymentClaim_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
