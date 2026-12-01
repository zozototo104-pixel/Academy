import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { PDFDocument } from 'pdf-lib'
import { db } from '@/lib/db'
import { enqueueOutbox } from '@/lib/outbox'
import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { extractNumberedPdfPages, pagesNeedingOcr, planBookChunks, transcribeScannedDocumentWithVision } from '@/lib/book-reader'
import { fixArabicPdfText } from '@/lib/arabic-pdf-text'
import { textAiComplete, textAiCompleteJson } from '@/lib/text-ai'
import { thesisDigestSchema } from '@/lib/thesis-digest'

function words(text: string) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length
}

function enoughTime(deadlineMs: number, minMs = 20_000) {
  return deadlineMs - Date.now() >= minMs
}

function splitPlainTextToPages(text: string) {
  const normalized = String(text || '').replace(/\r/g, '').trim()
  const pages: Array<{ page: number; text: string; textProvenance: 'NATIVE_TEXT' }> = []
  for (let i = 0; i < normalized.length; i += 3500) pages.push({ page: pages.length + 1, text: normalized.slice(i, i + 3500), textProvenance: 'NATIVE_TEXT' })
  return pages.length ? pages : [{ page: 1, text: '', textProvenance: 'NATIVE_TEXT' as const }]
}

// Lock the parent before changing its chunks. Replacing the file or reclaiming
// the lease invalidates every pending write from the previous worker.
async function ownedWrite<T>(id: string, token: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db.$transaction(async tx => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "ThesisSubmission" WHERE "id" = ${id} AND "extractionLockToken" = ${token} FOR UPDATE`
    if (!rows.length) throw new Error('THESIS_LEASE_LOST')
    return work(tx)
  })
}

export const pendingExtraction = ['UPLOADED', 'EXTRACTING', 'ANALYZING']

async function claim(thesisId: string, retry: boolean) {
  const now = new Date()
  const token = randomUUID()
  const lockedUntil = new Date(Date.now() + 90_000)
  const updated = await db.thesisSubmission.updateMany({
    where: { id: thesisId, fileStorageKey: { not: null }, extractionStatus: { in: retry ? [...pendingExtraction, 'FAILED'] : pendingExtraction }, OR: [{ extractionLockedUntil: null }, { extractionLockedUntil: { lt: now } }] },
    data: { extractionLockedUntil: lockedUntil, extractionLockToken: token },
  })
  return updated.count > 0 ? token : null
}

async function release(thesisId: string, token: string) {
  await db.thesisSubmission.updateMany({ where: { id: thesisId, extractionLockToken: token }, data: { extractionLockedUntil: null, extractionLockToken: null } })
}

async function failWithToken(thesisId: string, token: string, error: string) {
  await db.thesisSubmission.updateMany({ where: { id: thesisId, extractionLockToken: token }, data: { extractionStatus: 'FAILED', extractionError: error.slice(0, 1000) } })
}

async function extractPdf(thesis: { id: string; extractionPagesDone: number | null; extractionStatus: string | null; wordCount: number | null }, token: string, buffer: Buffer, deadlineMs: number) {
  const pdf = await PDFDocument.load(buffer)
  const totalPages = pdf.getPageCount()
  const pagesDone = Number(thesis.extractionPagesDone || 0)
  const last = Math.min(totalPages, pagesDone + 8)
  const nums = Array.from({ length: last - pagesDone }, (_, index) => pagesDone + index + 1)
  if (!nums.length) {
    await db.thesisSubmission.update({ where: { id: thesis.id, extractionLockToken: token }, data: { extractionStatus: 'ANALYZING', extractionTotalPages: totalPages, pageCount: totalPages } })
    return { phase: 'ANALYZING', pagesDone, totalPages }
  }
  const extracted = await extractNumberedPdfPages(buffer, nums)
  const ocrRanges = pagesNeedingOcr(extracted)
  if (ocrRanges.length && !enoughTime(deadlineMs, 20_000)) {
    return { phase: thesis.extractionStatus || 'EXTRACTING', pagesDone, totalPages, deferred: true }
  }
  const pageMap = new Map(extracted.map((page) => [page.page, page]))
  for (const range of ocrRanges) {
    if (!enoughTime(deadlineMs, 20_000)) return { phase: thesis.extractionStatus || 'EXTRACTING', pagesDone, totalPages, deferred: true }
    const ocr = await transcribeScannedDocumentWithVision(buffer, range, deadlineMs)
    for (const page of ocr) pageMap.set(page.page, page)
  }
  const ordered = nums.map((page) => {
    const found = pageMap.get(page)
    if (!found) return { page, text: '', textProvenance: 'NATIVE_TEXT' as const }
    return found.textProvenance === 'NATIVE_TEXT' ? { ...found, text: fixArabicPdfText(found.text) } : found
  })
  const existing = await db.thesisChunk.count({ where: { thesisId: thesis.id } })
  const chunks = planBookChunks(ordered as any, 3000, 4000)
  await ownedWrite(thesis.id, token, async tx => {
    for (const chunk of chunks) {
      await tx.thesisChunk.upsert({
        where: { thesisId_index: { thesisId: thesis.id, index: existing + chunk.index } },
        create: { thesisId: thesis.id, index: existing + chunk.index, pageStart: chunk.pageStart, pageEnd: chunk.pageEnd, text: chunk.text, status: 'EXTRACTED' },
        update: { pageStart: chunk.pageStart, pageEnd: chunk.pageEnd, text: chunk.text, status: 'EXTRACTED' },
      })
    }
    const batchWords = ordered.reduce((sum, page) => sum + words(page.text), 0)
    await tx.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionStatus: last >= totalPages ? 'ANALYZING' : 'EXTRACTING', extractionPagesDone: last, extractionTotalPages: totalPages, pageCount: totalPages, wordCount: Number(thesis.wordCount || 0) + batchWords, extractionError: null } })
  })
  return { phase: last >= totalPages ? 'ANALYZING' : 'EXTRACTING', pagesDone: last, totalPages }
}

async function extractDocx(thesis: { id: string; extractionStatus: string | null }, token: string, buffer: Buffer, deadlineMs: number) {
  if (!enoughTime(deadlineMs, 10_000)) return { phase: thesis.extractionStatus || 'UPLOADED', deferred: true }
  const mammoth = await import('mammoth')
  const result = await mammoth.extractRawText({ buffer })
  const pages = splitPlainTextToPages(result.value)
  const chunks = planBookChunks(pages as any, 3000, 4000)
  await ownedWrite(thesis.id, token, async tx => {
    await tx.thesisChunk.deleteMany({ where: { thesisId: thesis.id } })
    for (const chunk of chunks) await tx.thesisChunk.create({ data: { thesisId: thesis.id, index: chunk.index, pageStart: null, pageEnd: null, text: chunk.text, status: 'EXTRACTED' } })
    await tx.thesisSubmission.update({ where: { id: thesis.id }, data: { extractionStatus: 'ANALYZING', extractionPagesDone: pages.length, extractionTotalPages: pages.length, pageCount: pages.length, wordCount: words(result.value), extractionError: null } })
  })
  return { phase: 'ANALYZING', pagesDone: pages.length, totalPages: pages.length }
}

async function analyze(thesisId: string, token: string, deadlineMs: number) {
  const chunks = await db.thesisChunk.findMany({ where: { thesisId, status: { in: ['EXTRACTED', 'FAILED'] }, attempts: { lt: 3 } }, orderBy: { index: 'asc' }, take: 3 })
  if (!chunks.length) {
    const failed = await db.thesisChunk.count({ where: { thesisId, status: 'FAILED' } })
    if (failed) throw new Error(`${failed} مقطع فشل`)
    return { phase: 'DIGEST' }
  }
  let analyzed = 0
  for (const chunk of chunks) {
    if (!enoughTime(deadlineMs, 20_000)) break
    try {
      const summary = await textAiComplete({
        taskLevel: 'ACADEMIC_DRAFT',
        temperature: 0.2,
        maxOutputTokens: 900,
        deadlineMs,
        purpose: 'ANALYSIS',
        taskType: 'THESIS_CHUNK_SUMMARY',
        system: 'لخص مقطعاً من بحث تخرج أكاديمي بالعربية بوضوح وبدون اختلاق.',
        history: [{ role: 'user', text: `لخص هذا المقطع في 150-250 كلمة، مع ذكر: الفكرة، المنهج، النتائج، والادعاءات إن وجدت.\n\n${chunk.text.slice(0, 6000)}` }],
      })
      if (!summary.trim()) throw new Error('لم يرجع تحليل المقطع نصاً')
      analyzed += 1
      await ownedWrite(thesisId, token, tx => tx.thesisChunk.update({ where: { id: chunk.id }, data: { summary: summary.trim().slice(0, 1800), status: 'ANALYZED', attempts: { increment: 1 } } }))
    } catch (error: any) {
      const attempts = chunk.attempts + 1
      await ownedWrite(thesisId, token, tx => tx.thesisChunk.update({ where: { id: chunk.id }, data: { attempts, status: attempts >= 3 ? 'FAILED' : 'EXTRACTED' } }))
      if (attempts >= 3) throw new Error(`فشل تلخيص المقطع ${chunk.index}`)
    }
  }
  return { phase: 'ANALYZING', analyzed, deferred: analyzed === 0 }
}

async function digest(thesisId: string, token: string, deadlineMs: number) {
  if (!enoughTime(deadlineMs, 20_000)) return { phase: 'ANALYZING', deferred: true }
  const chunks = await db.thesisChunk.findMany({ where: { thesisId, status: 'ANALYZED' }, orderBy: { index: 'asc' }, select: { index: true, summary: true } })
  if (!chunks.length || chunks.every(chunk => !chunk.summary?.trim())) throw new Error('لم يُستخرج نص قابل للتحليل من الملف')
  // Include every section in the synthesis, even for long documents.
  const summaryBudget = Math.max(1, Math.floor(24000 / chunks.length))
  const summaries = chunks.map((chunk) => `#${chunk.index}\n${chunk.summary?.slice(0, summaryBudget) || ''}`).join('\n\n')
  const raw = await textAiCompleteJson({
    taskLevel: 'ACADEMIC_CRITICAL',
    temperature: 0.1,
    maxOutputTokens: 2800,
    deadlineMs,
    purpose: 'ANALYSIS',
    taskType: 'THESIS_DIGEST',
    system: 'أنت محلل أبحاث أكاديمية. أرجع JSON فقط مطابقاً للمخطط المطلوب.',
    history: [{ role: 'user', text: `من ملخصات مقاطع بحث التخرج التالية، استخرج digest JSON بالمفاتيح: problem, objectives[], methodology, sample, tools[], keyFindings[], contributions[], literatureCoverage, referencesCount, weaknesses[], sectionMap[{title, chunkFrom, chunkTo}].\n\n${summaries}` }],
  })
  const match = raw.match(/\{[\s\S]*\}/)
  const parsed = thesisDigestSchema.parse(JSON.parse(match ? match[0] : raw))
  await ownedWrite(thesisId, token, async tx => {
    const thesis = await tx.thesisSubmission.update({
      where: { id: thesisId }, data: { digest: parsed, extractionStatus: 'READY', extractedAt: new Date(), extractionError: null },
      select: { title: true, fileVersion: true, userId: true, admission: { select: { userId: true, supervisorId: true } } },
    })
    const admission = thesis.admission
    if (admission?.supervisorId && admission.userId === thesis.userId) {
      await enqueueOutbox(tx, { key: `thesis-report:${thesisId}:${thesis.fileVersion}:${admission.supervisorId}`,
        kind: 'THESIS', recipientUserId: admission.supervisorId, title: 'تقرير بحث جاهز للمراجعة',
        body: `اكتمل تحليل نسخة ${thesis.fileVersion} من بحث «${thesis.title}».`, link: '/supervisor' })
    }
  })
  return { phase: 'READY' }
}

export async function processThesisStep(id: string, retry = false) {
  const token = await claim(id, retry)
  if (!token) return { locked: true }
  try {
    const deadlineMs = Date.now() + 50_000
    const current = await db.thesisSubmission.findUniqueOrThrow({ where: { id, extractionLockToken: token } })
    let phase = current.extractionStatus
    if (phase === 'FAILED') {
      const extracted = current.extractionTotalPages && current.extractionPagesDone === current.extractionTotalPages
      phase = extracted ? 'ANALYZING' : 'EXTRACTING'
      await ownedWrite(id, token, async tx => {
        await tx.thesisSubmission.update({ where: { id }, data: { extractionStatus: phase, extractionError: null } })
        await tx.thesisChunk.updateMany({ where: { thesisId: id, status: 'FAILED' }, data: { status: 'EXTRACTED', attempts: 0 } })
      })
    }
    if (phase === 'ANALYZING') {
      const step = await analyze(id, token, deadlineMs)
      if (step.phase === 'DIGEST') return await digest(id, token, deadlineMs)
      return step
    }
    const stored = await getFileBufferFromStorageOrBase64({ provider: current.fileStorageProvider, key: current.fileStorageKey, url: current.fileUrl, data: null, mimeType: current.fileMime })
    if (!stored?.buffer?.length) throw new Error('ملف البحث غير متوفر')
    if (current.fileMime?.includes('pdf') || stored.buffer.subarray(0, 4).toString() === '%PDF') {
      return await extractPdf(current, token, stored.buffer, deadlineMs)
    }
    return await extractDocx(current, token, stored.buffer, deadlineMs)
  } catch (error) {
    await failWithToken(id, token, error instanceof Error ? error.message : String(error))
    throw error
  } finally {
    await release(id, token)
  }
}
