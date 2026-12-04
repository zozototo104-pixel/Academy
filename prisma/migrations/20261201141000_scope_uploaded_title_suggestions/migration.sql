-- Existing offers remain optional pre-upload suggestions.
ALTER TABLE "ThesisTitleSuggestion" ADD COLUMN "changeFromThesisId" TEXT,
ADD COLUMN "changeFromFileVersion" INTEGER,
ADD COLUMN "changeFromTitle" TEXT;
