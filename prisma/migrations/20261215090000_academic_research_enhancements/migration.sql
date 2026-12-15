-- AlterTable
ALTER TABLE "AcademicResearchReviewAssignment" ADD COLUMN     "appreciationCertFileKey" TEXT,
ADD COLUMN     "appreciationCertFileName" TEXT,
ADD COLUMN     "appreciationCertMime" TEXT,
ADD COLUMN     "appreciationCertProvider" TEXT,
ADD COLUMN     "overdueNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "reminderSentAt" TIMESTAMP(3),
ADD COLUMN     "rubricScores" TEXT,
ADD COLUMN     "rubricTotal" INTEGER;

-- AlterTable
ALTER TABLE "AcademicResearchSubmission" ADD COLUMN     "aiPreScreenJson" TEXT,
ADD COLUMN     "aiPreScreenedAt" TIMESTAMP(3),
ADD COLUMN     "downloadsCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "journalIssueId" TEXT,
ADD COLUMN     "paperSerial" TEXT,
ADD COLUMN     "reviewSpeed" TEXT NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "viewsCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AcademicResearcherProfile" ADD COLUMN     "googleScholarUrl" TEXT,
ADD COLUMN     "orcidId" TEXT,
ADD COLUMN     "renewalPaymentId" TEXT,
ADD COLUMN     "renewalReminder30dSentAt" TIMESTAMP(3),
ADD COLUMN     "renewalReminder7dSentAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AcademicJournalIssue" (
    "id" TEXT NOT NULL,
    "volumeNumber" INTEGER NOT NULL,
    "issueNumber" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "titleAr" TEXT NOT NULL,
    "titleEn" TEXT,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicJournalIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AcademicJournalIssue_status_year_idx" ON "AcademicJournalIssue"("status", "year");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicJournalIssue_volumeNumber_issueNumber_key" ON "AcademicJournalIssue"("volumeNumber", "issueNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicResearchSubmission_paperSerial_key" ON "AcademicResearchSubmission"("paperSerial");

-- CreateIndex
CREATE INDEX "AcademicResearchSubmission_journalIssueId_status_idx" ON "AcademicResearchSubmission"("journalIssueId", "status");

-- AddForeignKey
ALTER TABLE "AcademicResearchSubmission" ADD CONSTRAINT "AcademicResearchSubmission_journalIssueId_fkey" FOREIGN KEY ("journalIssueId") REFERENCES "AcademicJournalIssue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

