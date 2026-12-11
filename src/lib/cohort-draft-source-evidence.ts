import type { Prisma } from '@prisma/client'
import { z } from 'zod'

type Scope = { cohortId: string; programId: string; semester: number; sourceBookId?: string | null }

const release = z.object({
  id: z.string(), revision: z.number().int().positive(), audience: z.string().nullable(), releasedAt: z.string(),
})
const evidence = z.object({
  version: z.literal(1), cohortId: z.string(), programId: z.string(), semester: z.number().int(),
  bookId: z.string(), sourceHash: z.string().regex(/^[0-9a-f]{64}$/), release: release.nullable(),
})
type Evidence = z.infer<typeof evidence>

// Called inside the same transaction as saving/reviewing. A digest is returned,
// never the underlying PDF, extracted text, storage location or external URL.
export async function captureCohortDraftSourceEvidence(tx: Prisma.TransactionClient, s: Scope, witnessId?: string): Promise<Evidence | null> {
  if (!s.sourceBookId) return null
  const [plan] = await tx.$queryRaw<{ progressive: boolean }[]>`
    SELECT "progressiveMaterialsEnabled" AS progressive FROM "ProgramLearningPlan"
    WHERE "programId" = ${s.programId} FOR SHARE`
  if (!plan) return null
  const [book] = await tx.$queryRaw<{ sourceHash: string }[]>`
    SELECT encode(sha256(convert_to(jsonb_build_array(
      "storageProvider", "storageKey", "fileUrl", link, "fileName", "mimeType", size, semester,
      encode(sha256(convert_to(data, 'UTF8')), 'hex'), encode(sha256(convert_to("textContent", 'UTF8')), 'hex')
    )::text, 'UTF8')), 'hex') AS "sourceHash"
    FROM "Book" WHERE id = ${s.sourceBookId} AND "programId" = ${s.programId}
      AND (semester IS NULL OR semester = ${s.semester}) FOR SHARE`
  if (!book) return null
  const base = { version: 1 as const, cohortId: s.cohortId, programId: s.programId, semester: s.semester, bookId: s.sourceBookId, sourceHash: book.sourceHash }
  if (!plan.progressive) return { ...base, release: null }
  // Recheck the exact saved release, never substitute some other valid release.
  const [m] = await tx.$queryRaw<{ id: string; revision: number; audience: string | null; releasedAt: Date }[]>`
    SELECT id, revision, "releaseCohortId" AS audience, "releasedAt" FROM "LearningMaterialMilestone"
    WHERE "bookId" = ${s.sourceBookId} AND "programId" = ${s.programId} AND semester = ${s.semester}
      AND status = 'CONFIRMED' AND "releasedAt" IS NOT NULL
      AND ("releaseCohortId" = ${s.cohortId} OR "releaseCohortId" IS NULL)
      AND (${witnessId ?? null}::text IS NULL OR id = ${witnessId ?? null}::text)
    ORDER BY "releaseCohortId" NULLS LAST, id LIMIT 1 FOR SHARE`
  return m ? { ...base, release: { ...m, releasedAt: m.releasedAt.toISOString() } } : null
}

// Only pass the persisted package here. Input schemas strip this reserved field.
// Older sourced rows must be explicitly saved again; do not backdate evidence.
async function matchPersistedSource(
  tx: Prisma.TransactionClient, s: Scope, rawPayload: unknown, allowSameSourceRerelease: boolean,
): Promise<boolean> {
  if (!rawPayload || typeof rawPayload !== 'object') return false
  const row = rawPayload as Record<string, unknown>
  if (row.cohortId !== s.cohortId || row.programId !== s.programId || row.semester !== s.semester ||
      (row.sourceBookId ?? null) !== (s.sourceBookId ?? null)) return false
  if (!s.sourceBookId) return row._sourceEvidence === undefined
  const stored = evidence.safeParse(row._sourceEvidence)
  if (!stored.success) return false
  const current = await captureCohortDraftSourceEvidence(tx, s, stored.data.release?.id)
  if (!current) return false
  const saved = stored.data
  if (!allowSameSourceRerelease) return JSON.stringify(evidence.parse(current)) === JSON.stringify(saved)
  // Before first start, the exact reviewed source must be readable now. An
  // explicit re-release of identical content to the same audience is enough;
  // a changed source, witness, or audience still requires a fresh review.
  return current.sourceHash === saved.sourceHash && current.cohortId === saved.cohortId
    && current.programId === saved.programId && current.semester === saved.semester
    && current.bookId === saved.bookId && (current.release === null && saved.release === null
      || !!current.release && !!saved.release && current.release.id === saved.release.id
        && current.release.audience === saved.release.audience
        && Date.parse(current.release.releasedAt) <= Date.now())
}

export function cohortDraftSourceStillCurrent(tx: Prisma.TransactionClient, s: Scope, rawPayload: unknown) {
  return matchPersistedSource(tx, s, rawPayload, false)
}

export function cohortDraftSourceReadyAtLaunch(tx: Prisma.TransactionClient, s: Scope, rawPayload: unknown) {
  return matchPersistedSource(tx, s, rawPayload, true)
}
