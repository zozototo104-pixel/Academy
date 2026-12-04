-- Additive; no historical attendance or completion is inferred.
ALTER TABLE "DefenseSession" ADD COLUMN "startedAt" TIMESTAMP(3), ADD COLUMN "endedAt" TIMESTAMP(3), ADD COLUMN "lifecycleRevision" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "DefenseAttendanceEvent" (
 "id" TEXT NOT NULL, "sessionId" TEXT NOT NULL, "phase" TEXT NOT NULL,
 "committeeRevision" INTEGER NOT NULL, "memberUserIds" JSONB NOT NULL,
 "studentPresent" BOOLEAN NOT NULL, "recordedById" TEXT NOT NULL,
 "reason" TEXT NOT NULL, "minutes" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "DefenseAttendanceEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DefenseAttendanceEvent_sessionId_phase_key" ON "DefenseAttendanceEvent"("sessionId","phase");
ALTER TABLE "DefenseAttendanceEvent" ADD CONSTRAINT "DefenseAttendanceEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
