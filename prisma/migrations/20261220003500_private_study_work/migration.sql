CREATE TABLE "PrivateStudyWork" (
  "userId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "value" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PrivateStudyWork_pkey" PRIMARY KEY ("userId", "scope"),
  CONSTRAINT "PrivateStudyWork_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
