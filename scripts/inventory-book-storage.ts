import { PrismaClient } from '@prisma/client'

// A single read-only page per invocation. No storage clients, filesystem paths,
// URLs, book contents, credentials, signed query strings or writes in the output.
const hostedQaName = 'academy_flexible_qa'
const localFixtureName = 'flexible_ci'

function requireHostedQaIdentity(value: string | undefined) {
  const identity = value?.trim()
  if (!identity || !/^[a-z0-9-]+:br-[a-z0-9-]+:academy_flexible_qa$/.test(identity)) {
    throw Error('QA project and branch identity required')
  }
  return identity
}

export function inventoryTarget(raw: string, approvedQaIdentity?: string) {
  const url = new URL(raw)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw Error('QA database required')
  const name = url.pathname.slice(1)
  if (name === localFixtureName && url.hostname === '127.0.0.1') return name
  if (name !== hostedQaName) throw Error('QA database required')
  requireHostedQaIdentity(approvedQaIdentity)
  return name
}

export async function inventoryPage(db: PrismaClient, expected: string, after: string, limit: number, approvedQaIdentity?: string) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw Error('Limit must be 1–200')
  if (expected !== hostedQaName && expected !== localFixtureName) throw Error('QA database required')
  const hostedIdentity = expected === hostedQaName ? requireHostedQaIdentity(approvedQaIdentity) : null
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const [identity] = await tx.$queryRaw<{ name: string; projectId: string | null; branchId: string | null }[]>`
      SELECT current_database() AS name, current_setting('neon.project_id', true) AS "projectId",
        current_setting('neon.branch_id', true) AS "branchId"
    `
    // Branches can have the same database name. Attest before reading Book.
    if (!identity || identity.name !== expected || (hostedIdentity
      ? !identity.projectId || !identity.branchId || [identity.projectId, identity.branchId, identity.name].join(':') !== hostedIdentity
      : Boolean(identity.projectId || identity.branchId))) throw Error('QA database identity mismatch')
    const rows = await tx.$queryRaw<{ id: string, keyed: boolean, objectStore: boolean, historicLocal: boolean, externalRef: boolean, embedded: boolean }[]>`
      SELECT id,
        COALESCE("storageKey", '') <> '' AS keyed,
        COALESCE("storageProvider" = 's3', false) AS "objectStore",
        (COALESCE("fileUrl", '') LIKE '/uploads/books/%' OR COALESCE(link, '') LIKE '/uploads/books/%') AS "historicLocal",
        (COALESCE("fileUrl", '') ~* '^https?://' OR COALESCE(link, '') ~* '^https?://') AS "externalRef",
        COALESCE(data <> '', false) AS embedded
      FROM "Book" WHERE id > ${after} ORDER BY id LIMIT ${limit + 1}
    `
    const page = rows.slice(0, limit)
    return { mode: 'dry-run', checkedDatabase: expected, checkedAt: new Date().toISOString(),
      objectsRead: 0, objectsChanged: 0, publicAccess: 'not-tested',
      records: page, after, next: rows.length > limit ? page[page.length - 1].id : null }
  })
}

async function main() {
  const args = process.argv.slice(2)
  if (!args.every(a => /^--(after|limit)=/.test(a))) throw Error('Only --after and --limit are supported')
  const raw = process.env.BOOK_STORAGE_QA_URL || ''
  const approvedQaIdentity = process.env.AACT_QA_DB_IDENTITY
  const expected = inventoryTarget(raw, approvedQaIdentity)
  const after = args.find(a => a.startsWith('--after='))?.slice(8) || ''
  const limit = Number(args.find(a => a.startsWith('--limit='))?.slice(8) || 100)
  const db = new PrismaClient({datasources:{db:{url:raw}}})
  try { console.log(JSON.stringify(await inventoryPage(db,expected,after,limit,approvedQaIdentity))) }
  finally { await db.$disconnect() }
}
if (import.meta.main) main().catch(() => {
  console.error('Book inventory did not complete: check QA identity, read-only access, arguments and connectivity.')
  process.exitCode = 1
})
