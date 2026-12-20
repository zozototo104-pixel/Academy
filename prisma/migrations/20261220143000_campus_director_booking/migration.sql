CREATE TABLE "CampusDirectorBooking" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "caseId" TEXT NOT NULL,
  "caseType" TEXT NOT NULL,
  "caseDecidedAt" TIMESTAMP(3) NOT NULL,
  "summary" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'BOOKED',
  "activeOwnerId" TEXT,
  "activeStartsAt" TIMESTAMP(3),
  "enteredAt" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CampusDirectorBooking_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CampusDirectorBooking_chronology" CHECK ("endsAt" > "startsAt"),
  CONSTRAINT "CampusDirectorBooking_lifecycle" CHECK (
    ("state" IN ('BOOKED','IN_SESSION') AND "activeOwnerId" IS NOT NULL AND "activeOwnerId" = "ownerId" AND "activeStartsAt" IS NOT NULL AND "activeStartsAt" = "startsAt" AND "closedAt" IS NULL)
    OR ("state" IN ('CANCELLED','ENDED') AND "activeOwnerId" IS NULL AND "activeStartsAt" IS NULL AND "closedAt" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "CampusDirectorBooking_activeOwnerId_key" ON "CampusDirectorBooking"("activeOwnerId");
CREATE UNIQUE INDEX "CampusDirectorBooking_activeStartsAt_key" ON "CampusDirectorBooking"("activeStartsAt");
CREATE INDEX "CampusDirectorBooking_ownerId_startsAt_idx" ON "CampusDirectorBooking"("ownerId","startsAt");
CREATE INDEX "CampusDirectorBooking_state_startsAt_endsAt_idx" ON "CampusDirectorBooking"("state","startsAt","endsAt");
