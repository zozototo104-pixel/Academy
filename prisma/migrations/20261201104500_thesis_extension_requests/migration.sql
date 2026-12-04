-- Additive, no backfill or alteration of existing academic deadlines.
CREATE TABLE "ThesisExtensionRequest" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "originalDeadline" TIMESTAMP(3) NOT NULL,
    "requestedDays" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "grantedDays" INTEGER,
    "validUntil" TIMESTAMP(3),
    "adminNote" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ThesisExtensionRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ThesisExtensionRequest_admissionId_enrollmentId_status_idx" ON "ThesisExtensionRequest"("admissionId", "enrollmentId", "status");
CREATE INDEX "ThesisExtensionRequest_status_createdAt_idx" ON "ThesisExtensionRequest"("status", "createdAt");
ALTER TABLE "ThesisExtensionRequest" ADD CONSTRAINT "ThesisExtensionRequest_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "AdmissionApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
