import type { Prisma } from '@prisma/client'

export type BookPageReadIssue = { page: number; kind: 'UNREADABLE' | 'PARTIAL'; reason: string }
const PAGE_ISSUES_PREFIX = 'BOOK_PAGE_ISSUES:'

/** Persist per-page reading limitations with the resumable job, without schema migration. */
export function parseBookPageReadIssues(lastError: string | null | undefined): BookPageReadIssue[] {
  if (!lastError) return []
  // Keep legacy ledger-only values readable, plus errors that carry the
  // ledger as a suffix. Provider/analysis errors must not destroy page evidence.
  const marker = lastError.startsWith(PAGE_ISSUES_PREFIX)
    ? 0 : lastError.lastIndexOf('\n' + PAGE_ISSUES_PREFIX) + 1
  if (marker < 0 || !lastError.slice(marker).startsWith(PAGE_ISSUES_PREFIX)) return []
  try {
    const parsed = JSON.parse(lastError.slice(marker + PAGE_ISSUES_PREFIX.length))
    if (!Array.isArray(parsed)) return []
    return parsed.filter((issue): issue is BookPageReadIssue =>
      Number.isSafeInteger(issue?.page) && issue.page > 0 &&
      (issue.kind === 'UNREADABLE' || issue.kind === 'PARTIAL') &&
      typeof issue.reason === 'string').map((issue) => ({
        page: issue.page, kind: issue.kind, reason: issue.reason.slice(0, 160),
      }))
  } catch { return [] }
}

const OCR_SOLO_PREFIX = 'BOOK_OCR_SOLO:'

/**
 * Pages whose last group OCR call died with the worker budget spent.
 * The next run must retry them one by one instead of repeating the same
 * group request that already consumed a full budget without deciding a
 * single page. Stored as its own lastError segment, always BEFORE the
 * page-issues segment, so every lastError writer must carry it forward.
 */
export function parseBookOcrSoloPages(lastError: string | null | undefined): number[] {
  if (!lastError) return []
  const match = lastError.match(new RegExp('(?:^|\\n)' + OCR_SOLO_PREFIX + '([0-9,]+)'))
  if (!match) return []
  return [...new Set(match[1].split(',').map((n) => Number(n))
    .filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b)
}

function bookLastErrorMessagePart(lastError: string | null | undefined): string {
  if (!lastError) return ''
  if (lastError.startsWith(OCR_SOLO_PREFIX) || lastError.startsWith(PAGE_ISSUES_PREFIX)) return ''
  let cut = lastError.length
  for (const prefix of [OCR_SOLO_PREFIX, PAGE_ISSUES_PREFIX]) {
    const idx = lastError.indexOf('\n' + prefix)
    if (idx >= 0 && idx < cut) cut = idx
  }
  return lastError.slice(0, cut)
}

/** Canonical lastError layout: message, solo segment, issues segment. */
function composeBookLastError(
  message: string,
  soloPages: readonly number[],
  issues: readonly BookPageReadIssue[],
): string | null {
  const parts: string[] = []
  if (message) parts.push(message)
  const solo = [...new Set(soloPages)]
    .filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b)
  if (solo.length) parts.push(OCR_SOLO_PREFIX + solo.join(','))
  if (issues.length) parts.push(PAGE_ISSUES_PREFIX + JSON.stringify([...issues].sort((a, b) => a.page - b.page)))
  return parts.length ? parts.join('\n') : null
}

/** Record (replacing) the solo-retry page set without touching the rest. */
export function withBookOcrSoloPages(previous: string | null | undefined, pages: readonly number[]): string {
  return composeBookLastError(
    bookLastErrorMessagePart(previous), pages, parseBookPageReadIssues(previous),
  ) ?? ''
}

/** A successful later re-read clears the corresponding old issue. */
export function mergeBookPageReadIssues(
  previous: string | null | undefined,
  processedPages: readonly number[],
  newIssues: readonly BookPageReadIssue[],
): string | null {
  const processed = new Set(processedPages)
  const byPage = new Map(parseBookPageReadIssues(previous)
    .filter((issue) => !processed.has(issue.page)).map((issue) => [issue.page, issue]))
  for (const issue of newIssues) if (Number.isSafeInteger(issue.page) && issue.page > 0) {
    byPage.set(issue.page, { page: issue.page, kind: issue.kind, reason: issue.reason.slice(0, 160) })
  }
  const report = [...byPage.values()].sort((a, b) => a.page - b.page)
  // Solo-retry pages that this batch processed are decided now; the rest
  // of the marker must survive the progress write or the resume loses it.
  const solo = parseBookOcrSoloPages(previous).filter((page) => !processed.has(page))
  return composeBookLastError('', solo, report)
}

/** Append the immutable page evidence when a later phase needs lastError. */
export function preserveBookPageReadIssues(previous: string | null | undefined, error: string): string {
  const message = String(error).slice(0, 2000)
  return composeBookLastError(message, parseBookOcrSoloPages(previous), parseBookPageReadIssues(previous)) ?? message
}

export function hasBookPageReadIssues(value: string | null | undefined): boolean {
  return parseBookPageReadIssues(value).length > 0
}

/**
 * Check the lease inside the SAME transaction that persists a page, chunk,
 * item or job counter. SELECT FOR UPDATE serializes this writer with the
 * next worker's claim (which updates the same BookReadJob row).
 * Ownership needs both startedAt and a live lease: an expired old worker
 * must not write even before the next cron has claimed the job.
 */
export async function assertBookReadLease(
  tx: Prisma.TransactionClient,
  id: string,
  claimedAt: Date,
): Promise<void> {
  const owned = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "BookReadJob"
    WHERE "id" = ${id}
      AND "status" = 'RUNNING'
      AND "startedAt" = ${claimedAt}
      AND "lockedUntil" > clock_timestamp()
    FOR UPDATE
  `
  if (owned.length !== 1) throw new Error('BOOK_READ_LEASE_LOST')
}

export const BOOK_READ_LOCK_MS = 270_000 // 240s work budget + 30s grace; below 300s maxDuration
export const BOOK_READ_RETRY_MS = 5 * 60_000
export const BOOK_READ_TRANSIENT_RETRY_MS = 60_000

// A router wait is job-wide. It must not consume a page or chunk attempt.
export function bookModelRetryAt(error: unknown, now = Date.now()): Date | null {
  const wait = error as { code?: unknown; retryAt?: unknown } | null
  if (wait?.code !== 'AI_AUTO_MODELS_COOLING_DOWN') return null
  const time = typeof wait.retryAt === 'string' ? Date.parse(wait.retryAt) : NaN
  // Router verdicts live at most one day. Never manufacture an admin STOP.
  return new Date(time > now && time <= now + 86_400_000 ? time : now + BOOK_READ_TRANSIENT_RETRY_MS)
}

const BOOK_READ_TRANSIENT_TERMS = [
  'ai_auto_models_cooling_down',
  // Step 5: a run timeout (TEXT_AI_RUN_TIMEOUT) is pausable/resumable —
  // the job keeps its progress and retryAt, never FAILED as exhausted.
  'text_ai_run_timeout',
  'ai_deadline_exceeded',
  'deadline',
  'timeout',
  'timed out',
  'abort',
  'high demand',
  'overloaded',
  'unavailable',
  '503',
  '429',
  'resource_exhausted',
  'rate limit',
  'book_extract_deadline',
  'book_read_time_budget_exhausted',
  'ai_academic_provider_unavailable',
  // Nobody was even attempted (every candidate skipped): a bench state that
  // clears when cooldowns expire — unless the strict billing rule below
  // proves every skip was a known no-balance mark.
  'text_ai_router_failed',
  'no_provider',
]

const BOOK_READ_BILLING_TERMS = [
  'no credits',
  'add credits',
  'insufficient credits',
  'credit balance',
  'payment required',
  'no balance',
  'no_balance',
  'recharge',
  'top up',
  'topup',
]

function hasTransientTerm(text: string): boolean {
  return BOOK_READ_TRANSIENT_TERMS.some((term) => text.includes(term))
}

function isBillingAttemptText(attempt: string): boolean {
  return BOOK_READ_BILLING_TERMS.some((term) => attempt.includes(term)) || /\b402\b/.test(attempt)
}

export type BookReadFailureKind = 'TRANSIENT' | 'BILLING' | 'CONFIG' | 'FATAL'

/**
 * Four-way classification of a book-read step failure (Haris's taxonomy,
 * 2026-11-04):
 * - TRANSIENT: provider pressure / temporary outage — pause and auto-retry
 *   from the same phase.
 * - BILLING: every available provider is KNOWN to be out of balance — stop
 *   for the operator (top up / enable another provider); retrying is futile.
 * - CONFIG: no provider is configured with a usable key — a settings error
 *   for the operator, never a transient outage.
 * - FATAL: anything else (book/content problems) — fail loudly as before.
 *
 * BILLING is deliberately strict (Haris's audit rule): it requires that
 * every router attempt failed with a billing refusal AND every skipped
 * candidate carries the NO_BALANCE mark. Any cooldown / health / dead-model
 * / rate-limit skip means some provider's state is merely temporary, so the
 * verdict falls back to TRANSIENT instead of declaring a final billing stop.
 */
export function classifyBookReadFailure(message: unknown): BookReadFailureKind {
  if (bookModelRetryAt(message)) return 'TRANSIENT'
  const text = String(message || '').toLowerCase()
  if (!text.trim()) return 'FATAL'
  // All remaining enrichment chunks have a persisted provider backoff.
  // Do not declare the book complete or permanently failed: cron resumes
  // the same job when models recover.
  if (text.includes('book_enrich_deferred')) return 'TRANSIENT'
  if (
    text.includes('text_ai_router_not_configured')
    || text.includes('not_configured')
    || text.includes('no api key')
    || text.includes('missing api key')
  ) return 'CONFIG'
  const skipMarker = '|| تخطّى:'
  const markerIndex = text.indexOf(skipMarker)
  const attemptsPart = (markerIndex >= 0 ? text.slice(0, markerIndex) : text).trim()
  const skipsPart = markerIndex >= 0 ? text.slice(markerIndex + skipMarker.length).trim() : ''
  const skipReasons = [...skipsPart.matchAll(/\(([^)]+)\)/g)].map((match) => match[1].trim().toUpperCase())
  const attempts = attemptsPart.split(' | ').map((attempt) => attempt.trim()).filter(Boolean)
  const bareRouterFailure = attempts.length === 1 && attempts[0] === 'text_ai_router_failed'
  if (!bareRouterFailure && attempts.length > 0 && attempts.every(isBillingAttemptText) && skipReasons.every((reason) => reason === 'NO_BALANCE')) return 'BILLING'
  if (bareRouterFailure && skipReasons.length > 0 && skipReasons.every((reason) => reason === 'NO_BALANCE')) return 'BILLING'
  // Any recorded skip that is not a no-balance mark proves a temporary or
  // unknown provider state was in play (cooldown, health, dead model, rate
  // gate, no models) — the failure is pausing, never a final billing stop.
  if (skipReasons.length > 0) return 'TRANSIENT'
  if (hasTransientTerm(text)) return 'TRANSIENT'
  return 'FATAL'
}

export function isTransientBookReadError(message: unknown): boolean {
  return classifyBookReadFailure(message) === 'TRANSIENT'
}

export function planBookReadJobResume(lastJob: { status?: string | null; phase?: string | null } | null | undefined, restart?: boolean): 'RESUME' | 'CREATE' {
  if (restart) return 'CREATE'
  if (lastJob?.status === 'FAILED' && ['EXTRACT', 'ANALYZE', 'ENRICH'].includes(String(lastJob.phase || ''))) return 'RESUME'
  return 'CREATE'
}

export function canRunBookReadJob(job: { status: string; retryAt: Date | null }, now: Date): boolean {
  return ['QUEUED', 'RUNNING', 'PAUSED'].includes(job.status) && (job.status !== 'PAUSED' || !job.retryAt || job.retryAt <= now)
}

export function bookReadLockWhere(id: string, now: Date) {
  return {
    id,
    status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] },
    OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    AND: [{ OR: [{ status: { not: 'PAUSED' } }, { retryAt: null }, { retryAt: { lte: now } }] }],
  }
}

export async function claimBookReadLock(db: { bookReadJob: { updateMany: (args: any) => Promise<{ count: number }> } }, id: string, now = new Date()): Promise<boolean> {
  const updated = await db.bookReadJob.updateMany({
    where: bookReadLockWhere(id, now),
    data: { lockedUntil: new Date(now.getTime() + BOOK_READ_LOCK_MS), status: 'RUNNING', startedAt: now },
  })
  return updated.count === 1
}

/** Release only the lease owned by this step. A STOP keeps its manual pause;
 * a RESUME during an in-flight step becomes runnable as soon as it finishes.
 * Stale workers cannot clear the lease of another worker or another book.
 */
export async function releaseBookReadLock(
  db: { bookReadJob: { updateMany: (args: any) => Promise<{ count: number }> } },
  id: string,
  claimedAt: Date,
  cron: boolean,
): Promise<void> {
  const base = { id, startedAt: claimedAt }
  const manualStopAt = new Date('9999-12-31T00:00:00.000Z')
  // The original success path requeues a RUNNING job.
  if ((await db.bookReadJob.updateMany({
    where: { ...base, status: 'RUNNING' },
    data: { status: 'QUEUED', lockedUntil: null, retryAt: null },
  })).count) return
  // An admin may pause the book before the worker finishes. Unlock only;
  // do not reset the manual stop, and do not cancel background scheduling.
  if ((await db.bookReadJob.updateMany({
    where: { ...base, status: 'PAUSED', retryAt: manualStopAt },
    data: { lockedUntil: null },
  })).count) return
  // A RESUME during the provider call leaves QUEUED with our old lock.
  if ((await db.bookReadJob.updateMany({
    where: { ...base, status: 'QUEUED' },
    data: { lockedUntil: null },
  })).count) return
  // Preserve the legacy cron-only handling for automatic PAUSED retries.
  if (cron) await db.bookReadJob.updateMany({
    where: { ...base, status: 'PAUSED', OR: [{ retryAt: null }, { retryAt: { lt: new Date('9999-01-01T00:00:00.000Z') } }] },
    data: { status: 'QUEUED', lockedUntil: null, retryAt: null },
  })
}
