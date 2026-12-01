-- Add scope without modifying historical decisions or titles.
ALTER TABLE "ThesisTopicRequest" ADD COLUMN "admissionId" TEXT;

-- Only a single historical admission for the exact account/program is
-- unambiguous. Do not guess when two admissions exist, even if one is rejected,
-- or when the only admission was created after the title request.
WITH unique_admissions AS (
  SELECT "userId", "programId", min("id") AS "id"
  FROM "AdmissionApplication"
  WHERE "userId" IS NOT NULL AND "programId" IS NOT NULL
  GROUP BY "userId", "programId"
  HAVING count(*) = 1
)
UPDATE "ThesisTopicRequest" r
SET "admissionId" = a."id"
FROM unique_admissions u
JOIN "AdmissionApplication" a ON a."id" = u."id"
WHERE r."userId" = u."userId" AND r."programId" = u."programId"
  AND a."createdAt" <= r."createdAt" AND a."status" <> 'REJECTED';

CREATE INDEX "ThesisTopicRequest_admissionId_createdAt_idx" ON "ThesisTopicRequest"("admissionId", "createdAt");
ALTER TABLE "ThesisTopicRequest" ADD CONSTRAINT "ThesisTopicRequest_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "AdmissionApplication"("id") ON DELETE SET NULL ON UPDATE CASCADE;
