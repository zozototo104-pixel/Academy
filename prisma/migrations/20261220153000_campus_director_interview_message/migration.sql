CREATE TABLE "CampusDirectorInterviewMessage" (
  "id" TEXT NOT NULL,
  "bookingId" TEXT NOT NULL,
  "senderRole" TEXT NOT NULL,
  "messageKey" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampusDirectorInterviewMessage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampusDirectorInterviewMessage_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "CampusDirectorBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CampusDirectorInterviewMessage_sender" CHECK ("senderRole" IN ('STUDENT','REVIEWER'))
);
CREATE UNIQUE INDEX "CampusDirectorInterviewMessage_replay_key" ON "CampusDirectorInterviewMessage"("bookingId","senderRole","messageKey");
CREATE INDEX "CampusDirectorInterviewMessage_order_idx" ON "CampusDirectorInterviewMessage"("bookingId","createdAt","id");
