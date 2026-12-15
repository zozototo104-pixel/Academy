import { expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { readinessWaitError, verdict } from '../../src/lib/ai-auto-readiness'
import { classifyBookReadFailure, bookModelRetryAt } from '../../src/lib/book-read-job-control'

const url = process.env.RESEARCH_TEST_DB
const isolated = url && url === process.env.DATABASE_URL &&
  new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci'
const pgTest = isolated ? test : test.skip
const wait = () => readinessWaitError([verdict('PAYMENT_REQUIRED', 'task'), verdict('QUOTA', 'task', Date.now(), 120000)])
const passage = 'تدرس البحوث الأكاديمية أثر أساليب التعليم المختلفة في اكتساب المهارات المعرفية لدى الطلبة من خلال الملاحظة والقياس والتجريب.'

test('structured waits override billing details without changing permanent errors', () => {
  const error = wait()
  expect(classifyBookReadFailure(error)).toBe('TRANSIENT')
  expect(bookModelRetryAt(error)?.toISOString()).toBe(error.retryAt)
  expect(bookModelRetryAt(new Error('BOOK_PDF_REQUIRED'))).toBeNull()
  expect(classifyBookReadFailure('BOOK_PDF_REQUIRED')).toBe('FATAL')
})

pgTest('same book job resumes the pending chunk after both manual and scheduled waits', async () => {
  const db = new PrismaClient()
  const oldSecret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'test-book-cron'
  mock.module('@/lib/db', () => ({ db }))
  mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ role: 'ADMIN' }) }))
  mock.module('@/lib/ai-health', () => ({ claimAiHealthRun: async () => false }))
  mock.module('@/lib/book-repair-job', () => ({ hasActiveBookRepairJob: async () => false, runBookRepairScanStep: async () => {} }))
  mock.module('@/lib/unit-regeneration-link', () => ({ loadReadableBookPdfBuffer: async () => null, resumePendingUnitRegenerations: async () => {} }))
  mock.module('@/lib/book-outline', () => ({ buildBookOutline: async () => {} }))
  const calls: string[] = []
  const error = wait()
  mock.module('@/lib/gemini', () => ({ geminiCompleteJson: async (opts: { history: { text: string }[] }) => {
    const label = opts.history[0].text.includes('ALPHA') ? 'A' : 'B'
    calls.push(label)
    if (label === 'B' && calls.length < 4) throw error
    return '{"items":[]}'
  } }))
  const program = await db.program.create({ data: { slug: 'book-' + crypto.randomUUID(), category: 'DIPLOMA', titleAr: 'اختبار', description: passage } })
  const programId = program.id
  const book = await db.book.create({ data: { programId, title: 'اختبار الاستئناف' } })
  const bookId = book.id
  try {
    const admin = await import('../../src/app/api/admin/books/[id]/read-step/route')
    const cron = await import('../../src/app/api/cron/book-read-jobs/route')
    const job = await db.bookReadJob.create({ data: { bookId, programId, status: 'QUEUED', phase: 'ANALYZE', totalPages: 2, pagesDone: 2, totalChunks: 2 } })
    const where = { id: job.id }
    await db.bookChunk.createMany({ data: ['ALPHA', 'BETA'].map((label, index) => ({
      bookId, programId, index, text: label + ' ' + passage, pageStart: index + 1, pageEnd: index + 1,
      charCount: passage.length, contentHash: label, textProvenance: 'NATIVE_TEXT', status: 'EXTRACTED', attempts: index * 2,
    })) })
    const step = () => admin.POST(new NextRequest('http://localhost/read', { method: 'POST' }), { params: Promise.resolve({ id: bookId }) })
    const tick = () => cron.GET(new NextRequest('http://localhost/cron', { headers: { authorization: 'Bearer test-book-cron' } }))
    const due = () => db.bookReadJob.update({ where, data: { retryAt: new Date(Date.now() - 1000) } })
    const paused = async () => {
      const current = await db.bookReadJob.findUniqueOrThrow({ where })
      expect(current).toMatchObject({ id: job.id, phase: 'ANALYZE', status: 'PAUSED', pagesDone: 2, chunksAnalyzed: 1, chunksFailed: 0, lockedUntil: null, finishedAt: null })
      expect(current.retryAt?.toISOString()).toBe(error.retryAt)
      const chunks = await db.bookChunk.findMany({ where: { bookId }, orderBy: { index: 'asc' } })
      expect(chunks.map(c => [c.status, c.attempts])).toEqual([['ANALYZED', 0], ['EXTRACTED', 2]])
    }
    expect((await (await step()).json()).skipped).toBe('AI_AUTO_MODELS_COOLING_DOWN')
    await paused()
    const controls = await import('../../src/app/api/admin/books/[id]/read-job/route')
    const control = async (action: 'RESUME' | 'STOP', force = false) => (await controls.POST(new NextRequest('http://localhost/read-job', {
      method: 'POST', body: JSON.stringify(force ? { action, force: true } : { action }),
    }), { params: Promise.resolve({ id: bookId }) })).json()
    const ledger = 'BOOK_OCR_SOLO:2\nBOOK_PAGE_ISSUES:[{"page":1,"kind":"PARTIAL","reason":"test"}]'
    await db.bookReadJob.update({ where, data: { lastError: ledger } })
    expect(await control('RESUME')).toMatchObject({ skipped: 'RETRY_NOT_DUE', job: { id: job.id, retryAt: error.retryAt } })
    expect((await (await step()).json()).skipped).toBe('RETRY_NOT_DUE')
    expect((await control('STOP')).manuallyStopped).toBe(true)
    await tick()
    expect(await control('RESUME')).toMatchObject({
      manuallyStopped: false, skipped: 'RETRY_NOT_DUE', job: { id: job.id, lastError: ledger, retryAt: error.retryAt },
    })
    await paused()
    await tick()
    expect(calls).toEqual(['A', 'B'])
    await due()
    await tick()
    await paused()
    // Explicit force: true overrides active retryAt cooldown (e.g. after Admin swaps in a fresh API key)
    expect(await control('RESUME', true)).toMatchObject({ job: { id: job.id, status: 'QUEUED', retryAt: null } })
    await tick()
    expect(calls).toEqual(['A', 'B', 'B', 'B'])
    expect(await db.bookReadJob.findUniqueOrThrow({ where })).toMatchObject({ id: job.id, status: 'COMPLETED', phase: 'DONE', chunksAnalyzed: 2, chunksFailed: 0, retryAt: null })
    expect(await db.bookReadJob.count({ where: { bookId } })).toBe(1)
  } finally {
    if (oldSecret == null) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = oldSecret
    await db.book.delete({ where: { id: bookId } })
    await db.program.delete({ where: { id: programId } })
    await db.$disconnect()
  }
})

pgTest('OCR checkpoints the decided prefix and retries only the undecided page', async () => {
  const { __testExtractPdfBatchInnerForTests: extract } = await import('../../src/lib/book-reader')
  let pagesDone = 0
  const calls: number[][] = []
  const error = wait()
  const run = () => extract({
    buffer: Buffer.alloc(0), bookId: 'book', programId: 'program', jobId: 'same', pagesDone, totalPages: 2,
    existingChunks: pagesDone, deadlineMs: Date.now() + 90000,
    extractPages: async (_, pages) => {
      calls.push([...pages])
      return pages.map(page => ({ page, text: page === 1 ? passage : '', textProvenance: 'NATIVE_TEXT' as const }))
    },
    ocrPages: async () => {
      if (!pagesDone) throw error
      return [{ page: 2, text: passage, textProvenance: 'VISION_OCR' }]
    },
    store: { upsertChunk: async () => {}, saveProgress: async (_, n, _total, _chunks, _phase, issues) => {
      expect(issues).toEqual([])
      pagesDone = n
    } },
  })
  await expect(run()).rejects.toBe(error)
  expect(pagesDone).toBe(1)
  expect((await run()).phase).toBe('ANALYZE')
  expect(calls).toEqual([[1, 2], [2]])
})
