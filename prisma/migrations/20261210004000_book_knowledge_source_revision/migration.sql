ALTER TABLE "BookKnowledgeItem" ADD COLUMN "progressiveSourceRevision" TEXT,
ADD COLUMN "progressiveArchivedByRevision" TEXT;

-- A book already tracking replacement does not prove provenance for older items.
-- No academic artifact is deleted or guessed to belong to the latest source.
UPDATE "BookKnowledgeItem" AS item
SET "progressiveArchivedByRevision" = book."progressiveSourceRevision"
FROM "Book" AS book
WHERE item."bookId" = book."id"
  AND item."kbVersion" = 1
  AND book."progressiveSourceRevision" IS NOT NULL;

CREATE INDEX "BookKnowledgeItem_bookId_progressiveSourceRevision_idx"
ON "BookKnowledgeItem"("bookId", "progressiveSourceRevision");
