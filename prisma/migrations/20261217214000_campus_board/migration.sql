CREATE TABLE "CampusBoardEntry" (
  "sessionId" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "slot" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampusBoardEntry_pkey" PRIMARY KEY ("sessionId", "audience", "slot"),
  CONSTRAINT "CampusBoardEntry_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LectureSession"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "CampusBoardEntry_updatedAt_idx" ON "CampusBoardEntry"("updatedAt");

CREATE TABLE "CampusTicketReply" (
  "ticketId" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampusTicketReply_pkey" PRIMARY KEY ("ticketId"),
  CONSTRAINT "CampusTicketReply_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "HumanHandoffRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
