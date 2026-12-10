ALTER TABLE "Book" ADD COLUMN "progressiveSourceRevision" TEXT,
ADD COLUMN "progressiveSourceKind" TEXT;

CREATE TABLE "BookSourceTextArchive" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "previousRevision" TEXT,
    "previousSourceKind" TEXT,
    "replacedByRevision" TEXT NOT NULL,
    "textContent" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BookSourceTextArchive_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BookSourceTextArchive_replacedByRevision_key" ON "BookSourceTextArchive"("replacedByRevision");
CREATE INDEX "BookSourceTextArchive_bookId_archivedAt_idx" ON "BookSourceTextArchive"("bookId", "archivedAt");
ALTER TABLE "BookSourceTextArchive" ADD CONSTRAINT "BookSourceTextArchive_bookId_fkey"
FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
