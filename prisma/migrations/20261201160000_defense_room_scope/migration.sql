-- Preserve historical room records with a NULL session; do not guess the attempt.
ALTER TABLE "DefenseParticipant" ADD COLUMN "sessionId" TEXT;
CREATE INDEX "DefenseParticipant_sessionId_thesisId_idx" ON "DefenseParticipant"("sessionId", "thesisId");
ALTER TABLE "DefenseParticipant" ADD CONSTRAINT "DefenseParticipant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DefenseSignal" ADD COLUMN "sessionId" TEXT;
CREATE INDEX "DefenseSignal_sessionId_thesisId_idx" ON "DefenseSignal"("sessionId", "thesisId");
ALTER TABLE "DefenseSignal" ADD CONSTRAINT "DefenseSignal_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DefenseGuestInvite" ADD COLUMN "sessionId" TEXT;
CREATE INDEX "DefenseGuestInvite_sessionId_thesisId_idx" ON "DefenseGuestInvite"("sessionId", "thesisId");
ALTER TABLE "DefenseGuestInvite" ADD CONSTRAINT "DefenseGuestInvite_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "DefenseSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
