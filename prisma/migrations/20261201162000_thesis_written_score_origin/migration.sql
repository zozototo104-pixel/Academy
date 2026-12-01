-- Existing scores retain their value and have no verified committee provenance.
ALTER TABLE "ThesisSubmission" ADD COLUMN "writtenScoreCommitteeRecorded" BOOLEAN NOT NULL DEFAULT false;
