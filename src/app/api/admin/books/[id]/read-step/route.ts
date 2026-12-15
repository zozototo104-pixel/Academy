import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { runExtractStep } from '@/lib/book-reader'
import { runAnalyzeStep, runEnrichStep } from '@/lib/book-chunk-analyzer'
import { buildBookOutline } from '@/lib/book-outline'
import { bookModelRetryAt, BOOK_READ_RETRY_MS, BOOK_READ_TRANSIENT_RETRY_MS, canRunBookReadJob, claimBookReadLock, releaseBookReadLock, classifyBookReadFailure, preserveBookPageReadIssues } from '@/lib/book-read-job-control'
import { hasActiveBookRepairJob } from '@/lib/book-repair-job'

export const runtime = 'nodejs'
export const maxDuration = 300
type Context = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, context: Context) {
  try {
    await requireAdmin()
    const { id } = await context.params
    const job = await db.bookReadJob.findFirst({ where: { bookId: id }, orderBy: { createdAt: 'desc' } })
    if (!job) return NextResponse.json({ error: 'لا توجد مهمة قراءة لهذا الكتاب بعد — ابدأ القراءة أولاً' }, { status: 404 })
    return NextResponse.json({ ok: true, job })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
    console.error('book read-step GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل حالة قراءة الكتاب' }, { status: 500 })
  }
}

export async function POST(_request: NextRequest, context: Context) {
  try {
    await requireAdmin()
  } catch {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const { id } = await context.params
  const job = await db.bookReadJob.findFirst({ where: { bookId: id, status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] } }, orderBy: { createdAt: 'desc' } })
  if (!job) {
    // No runnable job: answer honestly instead of a bare "not found" — the
    // job usually exists but is FAILED (restart it from the read button) or
    // already COMPLETED (a trailing step call after success is not an error).
    const latest = await db.bookReadJob.findFirst({ where: { bookId: id }, orderBy: { createdAt: 'desc' } })
    if (latest?.status === 'FAILED') {
      return NextResponse.json({ ok: false, error: 'آخر محاولة لقراءة هذا الكتاب فشلت — أعد بدء القراءة من زر «قراءة وتحليل كامل»', job: latest }, { status: 409 })
    }
    if (latest?.status === 'COMPLETED') {
      return NextResponse.json({ ok: true, skipped: 'ALREADY_COMPLETED', job: latest })
    }
    return NextResponse.json({ error: 'لا توجد مهمة قراءة لهذا الكتاب — ابدأ القراءة أولاً' }, { status: 404 })
  }
  const now = new Date()
  // Criterion 4 (second direction): enrichment must not step while a scan
  // repair is active on the same book — the repair owns the chunks until it
  // finishes or is stopped. The job stays queued; the admin retries later.
  if (await hasActiveBookRepairJob(id)) {
    return NextResponse.json({ ok: false, error: 'BOOK_REPAIR_JOB_ACTIVE', message: 'يوجد فحص إصلاح نشط لهذا الكتاب — انتظر حتى ينتهي ثم أعد المحاولة', job }, { status: 409 })
  }
  if (!canRunBookReadJob(job, now)) return NextResponse.json({ ok: true, skipped: 'RETRY_NOT_DUE', job })
  const claimed = await claimBookReadLock(db, job.id, now)
  if (!claimed) return NextResponse.json({ ok: true, skipped: 'LOCKED_OR_NOT_DUE' })

  try {
    const deadlineMs = Date.now() + 240_000
    let result: unknown
    if (job.phase === 'EXTRACT') {
      result = await runExtractStep(job.id, deadlineMs, now)
      if ((result as { phase?: string }).phase === 'ANALYZE' && Date.now() < deadlineMs - 1500) {
        result = { extraction: result, analysis: await runAnalyzeStep(job.id, deadlineMs, now) }
      }
    } else if (job.phase === 'ANALYZE') {
      result = await runAnalyzeStep(job.id, deadlineMs, now)
    } else if (job.phase === 'ENRICH') {
      result = await runEnrichStep(job.id, deadlineMs, now)
    } else {
      result = { phase: job.phase }
    }
    const current = await db.bookReadJob.findUnique({ where: { id: job.id }, select: { status: true, phase: true, createdAt: true, startedAt: true } })
    if (job.phase !== 'ENRICH' && current?.status === 'COMPLETED' && current.phase === 'DONE' && current.startedAt?.getTime() === now.getTime()) {
      // A source-backed draft is created from persisted chunks; all OCR work
      // was already performed during extraction. Never regenerate knowledge.
      try {
        const alreadyBuilt = await db.bookOutline.findFirst({
          where: { bookId: id, createdAt: { gte: current.createdAt } },
          select: { id: true },
        })
        if (!alreadyBuilt) {
          const draft = await buildBookOutline(id, { reuseReadChunks: true, deterministicOnly: true })
          result = { reading: result, outline: { id: draft.id, version: draft.version, sections: draft.sections.length, status: draft.status } }
        }
      } catch (outlineError) {
        // Successful reading must remain successful if outline indexing fails.
        console.error('Auto outline draft failed after book reading:', outlineError)
        result = { reading: result, outlineWarning: 'تعذر إنشاء مسودة الفهرس تلقائياً؛ يمكنك إعادة المحاولة من زر بناء الفهرس' }
      }
    }
    // Release our own lease even if an admin stopped/resumed this book while
    // the provider call was in flight. Do not touch another worker's lease.
    await releaseBookReadLock(db, job.id, now, false)
    // Keep lastError untouched: it contains the per-page issue ledger.
    const updated = await db.bookReadJob.findUniqueOrThrow({ where: { id: job.id } })
    let enrichment: { totalChunks: number; saturatedChunks: number; capacitySaturatedChunks: number; exhaustedChunks: number; addedItems: number; enrichmentTarget: number | null; completionKind: string } | undefined
    if (job.phase === 'ENRICH') {
      const [totalChunks, capacitySaturatedChunks, exhaustedChunks, addedItems] = await Promise.all([
        db.bookChunk.count({ where: { bookId: id, status: 'ANALYZED' } }),
        db.bookChunk.count({ where: { bookId: id, status: 'ANALYZED', saturatedAt: { not: null } } }),
        db.bookChunk.count({ where: { bookId: id, status: 'ANALYZED', saturatedAt: null, analysisPasses: { gte: 3 } } }),
        db.bookKnowledgeItem.count({ where: { bookId: id, kbVersion: 2, createdAt: { gte: job.createdAt } } }),
      ])
      // completionKind names base completion (10) vs final saturation (20)
      // explicitly; inline on purpose — see enrichmentCompletionKind in
      // book-chunk-analyzer, the canonical helper (20 is the only non-base target).
      enrichment = { totalChunks, saturatedChunks: capacitySaturatedChunks + exhaustedChunks, capacitySaturatedChunks, exhaustedChunks, addedItems, enrichmentTarget: job.enrichmentTarget ?? null, completionKind: job.enrichmentTarget === 20 ? 'FINAL_SATURATED' : 'BASE_COMPLETE' }
    }
    return NextResponse.json({ ok: true, result, job: updated, enrichment })
  } catch (error: any) {
    const message = String(error?.message || error)
    if (message === 'BOOK_READ_LEASE_LOST') {
      // Lease expiry/takeover is NOT a fatal book error. Requeue only if
      // this invocation still owns the job; never touch a newer worker or
      // undo an administrator's manual STOP.
      await releaseBookReadLock(db, job.id, now, false)
      const current = await db.bookReadJob.findUniqueOrThrow({ where: { id: job.id } })
      return NextResponse.json({ ok: true, skipped: 'LEASE_LOST', job: current })
    }
    const providerUnavailable = message.includes('AI_ACADEMIC_PROVIDER_UNAVAILABLE')
    // Four-way handling (Haris's taxonomy): pressure pauses and auto-retries;
    // proven billing exhaustion and missing configuration stop the job with
    // a clear operator message instead of futile retries; the rest fails.
    const waitUntil = bookModelRetryAt(error)
    const kind = waitUntil ? 'TRANSIENT' : classifyBookReadFailure(message)
    const transient = kind === 'TRANSIENT'
    const adminMessage = kind === 'BILLING'
      ? `نفد رصيد جميع المزودين المتاحين — عبّئ الرصيد أو فعّل مزوّدًا بديلًا ثم أعد بدء القراءة. التفاصيل: ${message}`
      : kind === 'CONFIG'
        ? `خطأ إعدادات: لا يوجد مزوّد ذكاء مُعدّ بمفتاح صالح — راجع إعدادات النظام ومفاتيح المزودين ثم أعد بدء القراءة. التفاصيل: ${message}`
        : message
    const previous = await db.bookReadJob.findUnique({ where: { id: job.id }, select: { lastError: true } })
    const changed = await db.bookReadJob.updateMany({
      where: { id: job.id, status: 'RUNNING', startedAt: now },
      data: {
        status: transient ? 'PAUSED' : 'FAILED',
        retryAt: waitUntil ?? (transient ? new Date(Date.now() + (providerUnavailable ? BOOK_READ_RETRY_MS : BOOK_READ_TRANSIENT_RETRY_MS)) : null),
        // Keep the per-page issue ledger; never overwrite an admin stop.
        lastError: waitUntil ? previous?.lastError : preserveBookPageReadIssues(previous?.lastError, adminMessage),
        lockedUntil: null,
      },
    })
    if (!changed.count) await releaseBookReadLock(db, job.id, now, false)
    const updated = await db.bookReadJob.findUniqueOrThrow({ where: { id: job.id } })
    if (changed.count && waitUntil) {
      return NextResponse.json({ ok: true, skipped: 'AI_AUTO_MODELS_COOLING_DOWN', job: updated })
    }
    return changed.count
      ? NextResponse.json({ ok: false, error: adminMessage, job: updated }, { status: transient ? 503 : 500 })
      : NextResponse.json({ ok: true, skipped: 'STOPPED_OR_COMPLETED', job: updated })
  }
}
