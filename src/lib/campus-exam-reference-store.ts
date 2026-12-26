import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { CAMPUS_EXAM_REFERENCE_TTL_MS, type CampusExamConversationScope, type CampusExamListSnapshot } from './campus-exam-conversation'

type ReferenceDatabase = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>
type Reference = CampusExamListSnapshot['references'][number]

const boundedKey = (value: string) => /^[a-zA-Z0-9_-]{1,120}$/.test(value)
const handlePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const validScope = (scope: CampusExamConversationScope) => Object.values(scope).every(boundedKey)

// Prisma binds JavaScript Date as timestamptz; these columns are TIMESTAMP(3)
// with UTC values. Explicit UTC at the SQL boundary avoids implicit conversion
// to the connection's timezone on both comparisons and INSERT.

function parseReferences(input: unknown): Reference[] | null {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) return null
  const output: Reference[] = []
  for (const row of input) {
    const value = row as Partial<Reference> | null
    if (!value || typeof value.key !== 'string' || !boundedKey(value.key) ||
        (value.kind !== 'UNIT' && value.kind !== 'SEMESTER') ||
        output.some(old => old.key === value.key && old.kind === value.kind)) return null
    output.push({ key: value.key, kind: value.kind })
  }
  return output
}

/** Persist only a server-built snapshot of a successful response. A handle grants no record access. */
export async function storeCampusExamReference(
  db: ReferenceDatabase, snapshot: CampusExamListSnapshot, now = Date.now(),
): Promise<string | null> {
  const { scope, shownAt } = snapshot
  const references = parseReferences(snapshot.references)
  const expiresAt = shownAt + CAMPUS_EXAM_REFERENCE_TTL_MS
  if (!validScope(scope) || !references || !Number.isSafeInteger(shownAt) || !Number.isSafeInteger(now) ||
      shownAt > now || expiresAt <= now) return null
  const id = randomUUID()
  const inserted = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO "CampusExamReference" ("id","sessionId","conversationId","programId","desk","examReferences","shownAt","expiresAt")
    SELECT ${id}, s."id", ${scope.conversationId}, ${scope.programId}, ${scope.desk},
           ${JSON.stringify(references)}::jsonb, (${new Date(shownAt)}::timestamptz AT TIME ZONE 'UTC'), (${new Date(expiresAt)}::timestamptz AT TIME ZONE 'UTC')
    FROM "Session" s JOIN "User" u ON u."id" = s."userId"
    WHERE s."id" = ${scope.sessionId} AND u."id" = ${scope.actorId} AND s."expiresAt" > (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
      AND u."status" = 'ACTIVE' AND u."role" = 'STUDENT' AND u."emailVerifiedAt" IS NOT NULL
    RETURNING "id"`
  return inserted[0]?.id ?? null
}

/** The caller supplies a session binding from auth, never the browser. Refresh the official exam facts after this read. */
export async function loadCampusExamReference(
  db: ReferenceDatabase, scope: CampusExamConversationScope, handle: unknown, now = Date.now(),
): Promise<CampusExamListSnapshot | null> {
  if (!validScope(scope) || typeof handle !== 'string' || !handlePattern.test(handle) || !Number.isSafeInteger(now)) return null
  const [stored] = await db.$queryRaw<{ examReferences: unknown; shownAt: Date }[]>`
    SELECT r."examReferences", r."shownAt"
    FROM "CampusExamReference" r
    JOIN "Session" s ON s."id" = r."sessionId" JOIN "User" u ON u."id" = s."userId"
    WHERE r."id" = ${handle} AND s."id" = ${scope.sessionId} AND u."id" = ${scope.actorId}
      AND r."conversationId" = ${scope.conversationId} AND r."programId" = ${scope.programId} AND r."desk" = ${scope.desk}
      AND r."shownAt" <= (${new Date(now)}::timestamptz AT TIME ZONE 'UTC') AND r."expiresAt" > (${new Date(now)}::timestamptz AT TIME ZONE 'UTC') AND s."expiresAt" > (${new Date(now)}::timestamptz AT TIME ZONE 'UTC')
      AND u."status" = 'ACTIVE' AND u."role" = 'STUDENT' AND u."emailVerifiedAt" IS NOT NULL`
  const references = parseReferences(stored?.examReferences)
  return stored && references ? { scope: { ...scope }, shownAt: +stored.shownAt, references } : null
}

/** Bounded cleanup; can run from the existing host maintenance path, not from a browser request. */
export function pruneCampusExamReferences(db: ReferenceDatabase, now = new Date()) {
  return db.$executeRaw`
    DELETE FROM "CampusExamReference" WHERE "id" IN (
      SELECT "id" FROM "CampusExamReference" WHERE "expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY "expiresAt" LIMIT 250 FOR UPDATE SKIP LOCKED
    )`
}
