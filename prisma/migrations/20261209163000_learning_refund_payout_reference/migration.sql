-- Do not rewrite settled payouts. Existing reference evidence remains in audit history.
ALTER TABLE "LearningCohortRefundRequest" ADD COLUMN "payoutReference" TEXT;
CREATE UNIQUE INDEX "LearningCohortRefundRequest_payoutReference_key"
  ON "LearningCohortRefundRequest"("payoutReference");
