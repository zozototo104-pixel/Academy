ALTER TABLE "CampusPresence" ADD COLUMN "social" TEXT;

CREATE TABLE "CampusGraduation" (
  "certificateId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "ticket" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampusGraduation_pkey" PRIMARY KEY ("certificateId"),
  CONSTRAINT "CampusGraduation_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "Certificate"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
