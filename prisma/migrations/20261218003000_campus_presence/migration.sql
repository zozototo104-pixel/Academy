CREATE TABLE "CampusPresence" (
  "actor" TEXT NOT NULL,
  "tab" TEXT NOT NULL,
  "room" TEXT NOT NULL,
  "place" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "seat" INTEGER,
  "signal" TEXT NOT NULL,
  "zoom" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampusPresence_pkey" PRIMARY KEY ("actor")
);
CREATE UNIQUE INDEX "CampusPresence_room_seat_key" ON "CampusPresence"("room","seat");
CREATE INDEX "CampusPresence_updatedAt_idx" ON "CampusPresence"("updatedAt");
CREATE INDEX "CampusPresence_room_updatedAt_idx" ON "CampusPresence"("room","updatedAt");
