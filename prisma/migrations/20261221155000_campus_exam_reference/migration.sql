CREATE TABLE "CampusExamReference" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "programId" TEXT NOT NULL,
  "desk" TEXT NOT NULL,
  "examReferences" JSONB NOT NULL,
  "shownAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampusExamReference_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampusExamReference_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampusExamReference_expiration" CHECK ("expiresAt" > "shownAt" AND "expiresAt" <= "shownAt" + INTERVAL '15 minutes'),
  CONSTRAINT "CampusExamReference_size" CHECK (CASE WHEN jsonb_typeof("examReferences")='array' THEN jsonb_array_length("examReferences") BETWEEN 1 AND 20 ELSE false END)
);
CREATE INDEX "CampusExamReference_sessionId_idx" ON "CampusExamReference"("sessionId");
CREATE INDEX "CampusExamReference_expiresAt_idx" ON "CampusExamReference"("expiresAt");
