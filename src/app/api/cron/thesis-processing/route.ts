import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { pendingExtraction, processThesisStep } from '@/lib/thesis-processor'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const stopAt = Date.now() + 225_000
  const maintenanceFailures: string[] = []
  // Housekeeping is independent of processing. Limit draft cleanup batches and
  // report any failure without starving the pending research queue.
  try {
    // Remove expired temporary draft chunks only, never submitted drafts/files.
    const expired = await db.thesisDraftChunk.findMany({ where: { createdAt: { lt: new Date(Date.now() - 86400000) } }, select: { id: true }, take: 500 })
    if (expired.length) await db.thesisDraftChunk.deleteMany({ where: { id: { in: expired.map(row => row.id) }, createdAt: { lt: new Date(Date.now() - 86400000) } } })
  } catch {
    maintenanceFailures.push('EXPIRED_DRAFT_CHUNKS')
    console.error('thesis-processing: expired draft cleanup failed')
  }
  try {
    // Reconcile abandoned leases even if no replacement is processed.
    await db.$executeRaw`UPDATE "ThesisAnalysisAttempt" a
    SET "state" = 'INTERRUPTED', "failureCode" = 'LEASE_OR_VERSION_LOST', "finishedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
    WHERE a."state" = 'STARTED' AND NOT EXISTS (
      SELECT 1 FROM "ThesisSubmission" t WHERE t."id" = a."thesisId"
      AND t."fileVersion" = a."fileVersion" AND t."extractionLockToken" = a."token"
      AND t."extractionLockedUntil" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
    )`
  } catch {
    maintenanceFailures.push('ABANDONED_ANALYSIS_LEASES')
    console.error('thesis-processing: abandoned lease cleanup failed')
  }
  const rows = await db.thesisSubmission.findMany({
    where: { extractionStatus: { in: pendingExtraction }, fileStorageKey: { not: null },
      OR: [{ extractionLockedUntil: null }, { extractionLockedUntil: { lt: new Date() } }] },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: 25, select: { id: true },
  })
  let failed = 0
  let processed = 0
  for (const row of rows) {
    if (Date.now() >= stopAt) break
    try { await processThesisStep(row.id); processed++ }
    catch { failed++ }
  }
  return NextResponse.json({ processed, failed, maintenanceFailures }, { status: failed || maintenanceFailures.length ? 500 : 200 })
}
