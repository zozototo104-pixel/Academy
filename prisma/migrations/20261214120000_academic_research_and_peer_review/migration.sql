-- CreateTable
CREATE TABLE "AcademicResearcherProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "admissionId" TEXT,
    "slug" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "fullNameEn" TEXT,
    "titleAr" TEXT,
    "specialization" TEXT,
    "institution" TEXT,
    "bio" TEXT,
    "country" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "accreditedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,
    "revokedById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedReason" TEXT,
    "deletedById" TEXT,
    "certificateId" TEXT,
    "idCardFileKey" TEXT,
    "idCardFileName" TEXT,
    "idCardMime" TEXT,
    "idCardProvider" TEXT,
    "idCardUploadedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicResearcherProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcademicResearchReviewer" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "specialty" TEXT,
    "institution" TEXT,
    "phone" TEXT,
    "userId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicResearchReviewer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcademicResearchSubmission" (
    "id" TEXT NOT NULL,
    "researcherId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleEn" TEXT,
    "abstract" TEXT NOT NULL,
    "keywords" TEXT,
    "specialization" TEXT,
    "fileKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "storageProvider" TEXT NOT NULL DEFAULT 'local',
    "revisionNumber" INTEGER NOT NULL DEFAULT 1,
    "declaredPeerReviewed" BOOLEAN NOT NULL DEFAULT false,
    "committeeNames" TEXT,
    "committeeProofFileKey" TEXT,
    "committeeProofFileName" TEXT,
    "committeeProofMime" TEXT,
    "committeeProofProvider" TEXT,
    "reviewFeeCents" INTEGER NOT NULL DEFAULT 0,
    "reviewPaymentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "adminNote" TEXT,
    "decisionReason" TEXT,
    "publishedAt" TIMESTAMP(3),
    "pubCertFileKey" TEXT,
    "pubCertFileName" TEXT,
    "pubCertMime" TEXT,
    "pubCertProvider" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedReason" TEXT,
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicResearchSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcademicResearchReviewAssignment" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verdict" TEXT,
    "notes" TEXT,
    "reportFileKey" TEXT,
    "reportFileName" TEXT,
    "reportMime" TEXT,
    "reportProvider" TEXT,
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicResearchReviewAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearcherProfile_userId_key" ON "AcademicResearcherProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearcherProfile_admissionId_key" ON "AcademicResearcherProfile"("admissionId");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearcherProfile_slug_key" ON "AcademicResearcherProfile"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearcherProfile_certificateId_key" ON "AcademicResearcherProfile"("certificateId");

-- CreateIndex
CREATE INDEX "AcademicResearcherProfile_status_expiresAt_idx" ON "AcademicResearcherProfile"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearchReviewer_email_key" ON "AcademicResearchReviewer"("email");

-- CreateIndex
CREATE INDEX "AcademicResearchReviewer_active_idx" ON "AcademicResearchReviewer"("active");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearchSubmission_reviewPaymentId_key" ON "AcademicResearchSubmission"("reviewPaymentId");

-- CreateIndex
CREATE INDEX "AcademicResearchSubmission_researcherId_status_idx" ON "AcademicResearchSubmission"("researcherId", "status");

-- CreateIndex
CREATE INDEX "AcademicResearchSubmission_track_status_idx" ON "AcademicResearchSubmission"("track", "status");

-- CreateIndex
CREATE INDEX "AcademicResearchSubmission_status_publishedAt_idx" ON "AcademicResearchSubmission"("status", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearchReviewAssignment_tokenHash_key" ON "AcademicResearchReviewAssignment"("tokenHash");

-- CreateIndex
CREATE INDEX "AcademicResearchReviewAssignment_submissionId_status_idx" ON "AcademicResearchReviewAssignment"("submissionId", "status");

-- CreateIndex
CREATE INDEX "AcademicResearchReviewAssignment_reviewerId_status_idx" ON "AcademicResearchReviewAssignment"("reviewerId", "status");

-- AddForeignKey
ALTER TABLE "AcademicResearcherProfile" ADD CONSTRAINT "AcademicResearcherProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearcherProfile" ADD CONSTRAINT "AcademicResearcherProfile_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "AdmissionApplication"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearcherProfile" ADD CONSTRAINT "AcademicResearcherProfile_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "Certificate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchReviewer" ADD CONSTRAINT "AcademicResearchReviewer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchSubmission" ADD CONSTRAINT "AcademicResearchSubmission_researcherId_fkey" FOREIGN KEY ("researcherId") REFERENCES "AcademicResearcherProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchSubmission" ADD CONSTRAINT "AcademicResearchSubmission_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchSubmission" ADD CONSTRAINT "AcademicResearchSubmission_reviewPaymentId_fkey" FOREIGN KEY ("reviewPaymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchReviewAssignment" ADD CONSTRAINT "AcademicResearchReviewAssignment_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "AcademicResearchSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicResearchReviewAssignment" ADD CONSTRAINT "AcademicResearchReviewAssignment_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "AcademicResearchReviewer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

