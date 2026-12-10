import { cleanApprovedQualityFlags } from '@/lib/question-bank-review'
import { bankReviewRevisionWhere, bankReviewEditMetadata } from '@/lib/question-bank-review-provenance'
import { after, NextRequest, NextResponse } from 'next/server'
import { Prisma, type QuestionBankItem } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { getAiGenerationProgress } from '@/lib/ai-generation-progress'
import { audit } from '@/lib/notify'
import { ensureQuestionBankGenerationJob, readQuestionBankJobTrace, runQuestionBankGenerationJobStepsUntil } from '@/lib/question-bank-job'
import { withTimedResponse, withTiming } from '@/lib/timing'
import {
  detectDistractorRationaleContradictions,
  serializeDistractorRationalesSafe,
} from '@/lib/distractor-rationale-consistency'

export const maxDuration = 300

const STATUSES = new Set(['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'ARCHIVED'])
const TYPES = new Set(['MCQ', 'TF', 'SHORT', 'ESSAY'])
const DIFFICULTIES = new Set(['EASY', 'MEDIUM', 'ADVANCED'])

function cleanText(value: unknown, max = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function safeJson(value: unknown, fallback: any = null) {
  try {
    if (typeof value === 'string') return JSON.parse(value)
    return value ?? fallback
  } catch (error) {
    console.warn('Failed to parse question bank JSON value; using fallback.', error)
    return fallback
  }
}


function norm(value: unknown) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function safeOptions(value: unknown, type: string) {
  const arr = Array.isArray(value) ? value : []
  const options = arr.map((x) => cleanText(x, 260)).filter(Boolean).slice(0, 6)
  if (type === 'TF') return ['صح', 'خطأ']
  if (type === 'MCQ') return options.length >= 3 ? options.slice(0, 4) : ['خيار أول', 'خيار ثانٍ', 'خيار ثالث', 'خيار رابع']
  return []
}

function parseImportedQuestions(value: unknown) {
  if (Array.isArray(value)) return value
  const text = String(value || '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return parsed
    if (Array.isArray(parsed?.questions)) return parsed.questions
  } catch (error) {
    console.warn('Failed to parse imported questions JSON; falling back to delimited rows.', error)
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const hasHeader = Boolean(lines[0] && /type|question|text|السؤال|النوع/i.test(lines[0]))
  const rows = (hasHeader ? lines.slice(1) : lines).map((line) => line.split(/\t|,/).map((x) => x.trim()))
  return rows.map((cols) => ({
    type: cols[0] || 'MCQ',
    text: cols[1] || cols[0],
    options: [cols[2], cols[3], cols[4], cols[5]].filter(Boolean),
    correctAnswer: cols[6] || '0',
    modelAnswer: cols[7] || '',
    difficulty: cols[8] || 'MEDIUM',
    sourceEvidence: cols[9] || '',
  })).filter((q) => cleanText(q.text, 1200).length > 8)
}

function sanitizeQuestion(raw: any, fallback: any, distractorRationales: string | null) {
  const type = TYPES.has(String(raw?.type || '').toUpperCase()) ? String(raw.type).toUpperCase() : 'MCQ'
  const difficulty = DIFFICULTIES.has(String(raw?.difficulty || '').toUpperCase()) ? String(raw.difficulty).toUpperCase() : 'MEDIUM'
  const text = cleanText(raw?.text || raw?.question || fallback.title, 1200)
  const options = safeOptions(raw?.options, type)
  let correctAnswer = raw?.correctAnswer != null ? String(raw.correctAnswer) : null
  if (correctAnswer != null && Number.isNaN(Number(correctAnswer))) {
    const index = options.findIndex((option) => option === correctAnswer)
    correctAnswer = index >= 0 ? String(index) : null
  }
  if (type === 'MCQ' && correctAnswer != null) correctAnswer = String(Math.max(0, Math.min(options.length - 1, Number(correctAnswer))))
  if (type === 'TF' && correctAnswer != null) correctAnswer = ['0', '1'].includes(correctAnswer) ? correctAnswer : null
  return {
    type,
    text,
    options: options.length ? JSON.stringify(options) : null,
    correctAnswer: type === 'MCQ' || type === 'TF' ? correctAnswer : null,
    modelAnswer: type === 'SHORT' || type === 'ESSAY' ? cleanText(raw?.modelAnswer || raw?.answer || fallback.summary, 1800) : cleanText(raw?.modelAnswer || '', 1200) || null,
    sourceEvidence: cleanText(raw?.sourceEvidence || fallback.summary, 1800) || null,
    sourceBookTitle: cleanText(raw?.sourceBookTitle || fallback.sourceBookTitle, 220) || null,
    sourceLocator: cleanText(raw?.sourceLocator || fallback.title, 220) || null,
    cognitiveSkill: cleanText(raw?.cognitiveSkill || 'UNDERSTAND', 40) || 'UNDERSTAND',
    difficulty,
    correctRationale: cleanText(raw?.correctRationale || raw?.rationale, 1000) || null,
    distractorRationales,
    qualityFlags: JSON.stringify(['SOURCE_LINKED', 'NEEDS_HUMAN_REVIEW']),
  }
}

async function insertBankQuestions(programId: string, questions: any[], meta: { generatedBy: string; status?: string; fallback?: any }) {
  const existing = await withTiming('db_question_bank_existing_texts', () => db.questionBankItem.findMany({ where: { programId }, select: { text: true } }))
  const seen = new Set(existing.map((q) => norm(q.text)))
  const rows: any[] = []
  let skippedDuplicates = 0
  for (const raw of questions) {
    const rationales = serializeDistractorRationalesSafe(raw?.distractorRationales ?? null)
    if (!rationales.ok) return { inserted: 0, skippedDuplicates, error: rationales.error }
    const q = sanitizeQuestion(raw, meta.fallback || {}, rationales.value)
    if (!q.text || q.text.length < 12) continue
    const key = norm(q.text)
    if (seen.has(key)) {
      skippedDuplicates++
      continue
    }
    seen.add(key)
    rows.push({ programId, ...q, status: meta.status || 'PENDING_REVIEW', generatedBy: meta.generatedBy, qualityFlags: q.qualityFlags || JSON.stringify(['NEEDS_HUMAN_REVIEW']) })
  }
  if (rows.length > 0) await withTiming('db_question_bank_create_many', () => db.questionBankItem.createMany({ data: rows }))
  return { inserted: rows.length, skippedDuplicates }
}

async function questionStats(programId: string) {
  const rows = await withTiming('db_question_bank_stats_rows', () => db.questionBankItem.findMany({ where: { programId }, select: { status: true, difficulty: true, type: true } }))
  return {
    total: rows.length,
    pending: rows.filter((x) => x.status === 'PENDING_REVIEW').length,
    approved: rows.filter((x) => x.status === 'APPROVED').length,
    rejected: rows.filter((x) => x.status === 'REJECTED').length,
    byDifficulty: { EASY: rows.filter((x) => x.difficulty === 'EASY').length, MEDIUM: rows.filter((x) => x.difficulty === 'MEDIUM').length, ADVANCED: rows.filter((x) => x.difficulty === 'ADVANCED').length },
    byType: { MCQ: rows.filter((x) => x.type === 'MCQ').length, TF: rows.filter((x) => x.type === 'TF').length, SHORT: rows.filter((x) => x.type === 'SHORT').length, ESSAY: rows.filter((x) => x.type === 'ESSAY').length },
  }
}

type ListedQuestion = Pick<QuestionBankItem,
  'id' | 'type' | 'text' | 'options' | 'correctAnswer' | 'modelAnswer' | 'sourceEvidence'
  | 'sourceLocator' | 'sourceBookTitle' | 'knowledgeItemId' | 'cognitiveSkill' | 'difficulty'
  | 'status' | 'qualityFlags' | 'generatedBy' | 'rejectedReason' | 'createdAt' | 'distractorRationales'
> & { verifierReason: string | null }

async function listQuestions(programId: string, status?: string | null) {
  const statusFilter = status && STATUSES.has(status) ? status : null
  const where = { programId, ...(statusFilter ? { status: statusFilter } : {}) }
  const total = await withTiming('db_question_bank_items_count', () => db.questionBankItem.count({ where }))
  // Trim the same whitespace as String.trim() before limiting each preview in Postgres.
  const whitespace = ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
  const rawItems = await withTiming('db_question_bank_items', () => db.$queryRaw<ListedQuestion[]>`
    SELECT "id", "type", "text", "options", "correctAnswer", "sourceLocator", "sourceBookTitle",
           "knowledgeItemId", "cognitiveSkill", "difficulty", "status", "qualityFlags", "generatedBy", "createdAt",
           "distractorRationales",
           NULLIF(LEFT(BTRIM("modelAnswer", ${whitespace}), 200), '') AS "modelAnswer",
           NULLIF(LEFT(BTRIM("sourceEvidence", ${whitespace}), 200), '') AS "sourceEvidence",
           NULLIF(LEFT(BTRIM("rejectedReason", ${whitespace}), 200), '') AS "rejectedReason",
           NULLIF(LEFT(BTRIM("reviewNotes", ${whitespace}), 200), '') AS "verifierReason"
    FROM "QuestionBankItem"
    WHERE "programId" = ${programId} ${statusFilter ? Prisma.sql`AND "status" = ${statusFilter}` : Prisma.empty}
    ORDER BY ("status" = 'PENDING_REVIEW') DESC, "createdAt" DESC, "id" ASC
    LIMIT 300
  `)
  const items = rawItems.map((item) => ({
    ...item,
    distractorRationaleIssues: detectDistractorRationaleContradictions({
      type: item.type,
      options: item.options,
      correctAnswer: item.correctAnswer,
      distractorRationales: item.distractorRationales,
      reviewNotes: item.verifierReason,
    }).reasons,
  }))
  return { items, itemsTruncated: total > items.length }
}

export async function GET(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    await withTiming('db_require_admin', () => requireAdmin())
    const programId = cleanText(req.nextUrl.searchParams.get('programId'), 80)
    const status = cleanText(req.nextUrl.searchParams.get('status'), 40)
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })
    const program = await withTiming('db_question_bank_program', () => db.program.findUnique({ where: { id: programId }, select: { id: true, titleAr: true } }))
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
    const pauseSetting = await withTiming('db_question_bank_pause_setting', () => db.setting.findUnique({ where: { key: `AI_TASK_PAUSE:QUESTION_BANK:${programId}` } }).catch(() => null))
    const paused = pauseSetting?.value ? safeJson(pauseSetting.value, null) : null
    const progress = await withTiming('db_question_bank_progress', () => getAiGenerationProgress('QUESTION_BANK', programId, 'ALL'))
    const jobs = await withTiming('db_question_bank_jobs', () => db.questionBankGenerationJob.findMany({ where: { programId }, orderBy: { createdAt: 'desc' }, take: 5 }))
    const jobsWithTrace = await Promise.all(jobs.map(async (job) => ({ ...job, trace: await readQuestionBankJobTrace(job.id).catch(() => null) })))
    const listed = await listQuestions(programId, status)
    return NextResponse.json({ program, stats: await questionStats(programId), ...listed, paused, progress, jobs: jobsWithTrace })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('question bank GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل بنك الأسئلة' }, { status: 500 })
  }
  })
}

export async function POST(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const admin = await withTiming('db_require_admin', () => requireAdmin())
    const limited = enforceApiRateLimit(req, 'admin-question-bank', 10, 60 * 1000, admin.id)
    if (limited) return limited
    const body = await req.json()
    const programId = cleanText(body?.programId, 80)
    const source = cleanText(body?.source, 40) || 'AI'
    const requestedTotal = Math.max(1, Math.min(200, Number(body?.count || 12)))
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })
    const program = await withTiming('db_question_bank_program', () => db.program.findUnique({ where: { id: programId }, select: { id: true, titleAr: true } }))
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })

    if (source === 'MANUAL') {
      const result = await insertBankQuestions(programId, [body?.question || body], { generatedBy: 'MANUAL', status: body?.approveNow ? 'APPROVED' : 'PENDING_REVIEW' })
      if (result.error) return NextResponse.json({ error: result.error }, { status: 400 })
      if (!result.inserted) return NextResponse.json({ error: 'لم يتم حفظ السؤال؛ قد يكون مكررًا أو غير مكتمل', skippedDuplicates: result.skippedDuplicates }, { status: 409 })
      await withTiming('db_audit_question_bank_manual', () => audit({ id: admin.id, name: admin.name }, 'ADD_QUESTION_BANK_ITEM', 'Program', programId, `إضافة ${result.inserted} سؤال يدوي إلى بنك أسئلة ${program.titleAr}`))
      return NextResponse.json({ ok: true, ...result, stats: await questionStats(programId), ...(await listQuestions(programId)) })
    }

    if (source === 'REVIEW_LEGACY_GROUNDING') {
      const legacy = await withTiming('db_question_bank_legacy_grounded', () => db.questionBankItem.findMany({ where: { programId, generatedBy: 'AI', qualityFlags: { contains: 'SOURCE_GROUNDED' } }, select: { id: true } }))
      if (legacy.length) {
        await withTiming('db_question_bank_legacy_update_many', () => db.questionBankItem.updateMany({ where: { id: { in: legacy.map((item) => item.id) } }, data: { status: 'PENDING_REVIEW', approvedBy: null, approvedAt: null, qualityFlags: JSON.stringify(['LEGACY_GROUNDING_UNVERIFIED', 'NEEDS_HUMAN_REVIEW']) } }))
      }
      await withTiming('db_audit_question_bank_legacy', () => audit({ id: admin.id, name: admin.name }, 'REVIEW_LEGACY_QUESTION_GROUNDING', 'Program', programId, `إعادة ${legacy.length} سؤال AI قديم إلى المراجعة دون حذف`))
      return NextResponse.json({ ok: true, marked: legacy.length, stats: await questionStats(programId), ...(await listQuestions(programId)) })
    }

    if (source === 'IMPORT') {
      const imported = parseImportedQuestions(body?.questions || body?.text || body?.csv)
      const result = await insertBankQuestions(programId, imported, { generatedBy: 'IMPORT', status: body?.approveNow ? 'APPROVED' : 'PENDING_REVIEW' })
      if (result.error) return NextResponse.json({ error: result.error }, { status: 400 })
      if (!result.inserted) return NextResponse.json({ error: 'لم يتم استيراد أسئلة جديدة؛ تحقق من التنسيق أو التكرار', skippedDuplicates: result.skippedDuplicates }, { status: 409 })
      await withTiming('db_audit_question_bank_import', () => audit({ id: admin.id, name: admin.name }, 'IMPORT_QUESTION_BANK', 'Program', programId, `استيراد ${result.inserted} سؤال إلى بنك أسئلة ${program.titleAr} وتجاوز ${result.skippedDuplicates} مكرر`))
      return NextResponse.json({ ok: true, ...result, stats: await questionStats(programId), ...(await listQuestions(programId)) })
    }

    const unitId = cleanText(body?.unitId, 80) || null
    await withTiming('db_question_bank_pause_delete_many', () => db.setting.deleteMany({ where: { key: { startsWith: `AI_TASK_PAUSE:QUESTION_BANK:${programId}` } } }).catch(() => null))
    const backgroundJob = await withTiming('db_question_bank_ensure_job', () => ensureQuestionBankGenerationJob({ programId, unitId, requested: requestedTotal, startNew: body?.startNew === true, manual: true }))
    after(() => runQuestionBankGenerationJobStepsUntil(backgroundJob.id, { budgetMs: 260_000 }).catch((error) => console.error('manual question bank after() runner failed:', error)))
    await withTiming('db_audit_question_bank_queue', () => audit({ id: admin.id, name: admin.name }, 'QUEUE_QUESTION_BANK_JOB', unitId ? 'Unit' : 'Program', unitId || programId, `تشغيل وظيفة بنك الأسئلة ${backgroundJob.id} للنطاق ${unitId ? 'وحدة' : 'برنامج'} من ${program.titleAr}`))
    return NextResponse.json({
      ok: false,
      job: backgroundJob,
      jobId: backgroundJob.id,
      requested: backgroundJob.requested,
      saved: backgroundJob.saved,
      remaining: Math.max(0, Number(backgroundJob.requested || 0) - Number(backgroundJob.saved || 0)),
      partial: true,
      paused: backgroundJob.status === 'PAUSED',
      error: backgroundJob.lastError || undefined,
      message: 'تم تشغيل وظيفة بنك الأسئلة في الخلفية. ستُستكمل من after() والـ cron.',
      stats: await questionStats(programId),
      ...(await listQuestions(programId)),
    }, { status: 202 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('question bank POST error:', e)
    return NextResponse.json({ error: 'تعذر توليد أسئلة بنك الأسئلة' }, { status: 500 })
  }
  })
}

export async function PATCH(req: NextRequest) {
  return withTimedResponse(async () => {
  try {
    const admin = await withTiming('db_require_admin', () => requireAdmin())
    const body = await req.json()
    const id = cleanText(body?.id, 80)
    if (!id) return NextResponse.json({ error: 'معرف السؤال مطلوب' }, { status: 400 })
    const existing = await withTiming('db_question_bank_item_for_patch', () => db.questionBankItem.findUnique({ where: { id } }))
    if (!existing) return NextResponse.json({ error: 'السؤال غير موجود' }, { status: 404 })
    const data: any = {}
    if (body?.status !== undefined) {
      const status = cleanText(body.status, 40)
      if (!STATUSES.has(status)) return NextResponse.json({ error: 'حالة السؤال غير صحيحة' }, { status: 400 })
      data.status = status
      if (status === 'APPROVED') { data.approvedBy = admin.id; data.approvedAt = new Date(); data.rejectedReason = null; data.qualityFlags = cleanApprovedQualityFlags(existing.qualityFlags) }
      if (status === 'REJECTED') { data.approvedBy = null; data.approvedAt = null; data.rejectedReason = cleanText(body?.rejectedReason, 500) || 'رفضته الإدارة أثناء المراجعة' }
    }
    for (const field of ['text', 'modelAnswer', 'sourceEvidence', 'sourceBookTitle', 'sourceLocator', 'cognitiveSkill', 'difficulty', 'correctRationale']) {
      if (body?.[field] !== undefined) data[field] = cleanText(body[field], field === 'text' ? 1200 : 1800) || null
    }
    if (body?.distractorRationales !== undefined) {
      const serialized = serializeDistractorRationalesSafe(body.distractorRationales)
      if (!serialized.ok) return NextResponse.json({ error: serialized.error }, { status: 400 })
      data.distractorRationales = serialized.value
    }
    if (body?.type !== undefined) {
      const type = cleanText(body.type, 20)
      if (TYPES.has(type)) data.type = type
    }
    if (body?.options !== undefined) data.options = JSON.stringify(safeOptions(body.options, data.type || existing.type || 'MCQ'))
    if (body?.correctAnswer !== undefined) data.correctAnswer = cleanText(body.correctAnswer, 20)
    const shouldValidateAnswer = body?.correctAnswer !== undefined || body?.options !== undefined || data.status === 'APPROVED'
    const finalType = data.type || existing.type
    const finalOptions = safeJson(data.options ?? existing.options, [])
    const finalCorrectAnswer = data.correctAnswer ?? existing.correctAnswer
    if (shouldValidateAnswer) {
      if (finalType === 'MCQ') {
        if (!Array.isArray(finalOptions) || finalOptions.length < 3 || finalOptions.length > 6) return NextResponse.json({ error: 'خيارات الاختيار المتعدد يجب أن تكون بين 3 و6' }, { status: 400 })
        const answerIndex = Number(finalCorrectAnswer)
        if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= finalOptions.length) return NextResponse.json({ error: 'الإجابة الصحيحة خارج نطاق الخيارات' }, { status: 400 })
      }
      if (finalType === 'TF' && !['0', '1'].includes(String(finalCorrectAnswer))) return NextResponse.json({ error: 'إجابة صح/خطأ يجب أن تكون 0 أو 1' }, { status: 400 })
    }
    const humanNote = body?.reviewNotes === undefined ? undefined : cleanText(body.reviewNotes, 1800) || null
    Object.assign(data, bankReviewEditMetadata(existing, { ...existing, ...data }, humanNote))
    // Compare the exact revision used for validation and approval. Concurrent
    // changes must win rather than restoring old proof or clearing a new edit.
    const reviewedRevision = bankReviewRevisionWhere(existing)
    let rationaleOverrideDetail: string | null = null
    if (data.status === 'APPROVED') {
      const rationaleCheck = detectDistractorRationaleContradictions({
        type: finalType,
        options: finalOptions,
        correctAnswer: finalCorrectAnswer,
        distractorRationales: data.distractorRationales !== undefined ? data.distractorRationales : existing.distractorRationales,
        reviewNotes: data.reviewNotes !== undefined ? data.reviewNotes : existing.reviewNotes,
      })
      if (!rationaleCheck.ok) {
        const overrideReason = cleanText(body?.overrideReason, 1000)
        if (body?.overrideDistractorRationale !== true || overrideReason.length < 8) {
          return NextResponse.json(
            {
              error: 'يوجد تناقض بين تبرير الخيارات الخاطئة والإجابة الصحيحة. صحّح التبرير أو اعتمد السؤال بتعليل إداري مكتوب (8 أحرف على الأقل).',
              details: rationaleCheck.reasons,
              code: 'DISTRACTOR_RATIONALE_CONTRADICTION',
            },
            { status: 409 },
          )
        }
        rationaleOverrideDetail = `${overrideReason} — ${rationaleCheck.reasons.join(' | ')}`
      }
    }
    // When approving via a distractor-rationale override, commit the approval
    // and the mandatory override audit entry atomically: if audit insert fails,
    // the transaction rolls back so no unaudited approval is ever persisted.
    const item = rationaleOverrideDetail
      ? await withTiming('db_question_bank_item_override_tx', () =>
          db.$transaction(async (tx) => {
            const updated = await tx.questionBankItem.update({ where: reviewedRevision, data })
            await tx.auditLog.create({
              data: {
                actorId: admin.id || null,
                actorName: admin.name || 'النظام',
                action: 'OVERRIDE_DISTRACTOR_RATIONALE',
                entity: 'QuestionBankItem',
                entityId: id,
                details: rationaleOverrideDetail,
              },
            })
            return updated
          }),
        )
      : await withTiming('db_question_bank_item_update', () => db.questionBankItem.update({ where: reviewedRevision, data }))
    await withTiming('db_audit_question_bank_patch', () => audit({ id: admin.id, name: admin.name }, 'REVIEW_QUESTION_BANK_ITEM', 'QuestionBankItem', id, `تحديث سؤال بنك الأسئلة إلى الحالة ${item.status}`))
    return NextResponse.json({
      ok: true,
      item: {
        ...item,
        distractorRationaleIssues: detectDistractorRationaleContradictions(item).reasons,
      },
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    if (e?.code === 'P2025') return NextResponse.json({ error: 'تغيّر السؤال أثناء الحفظ. حدّث الصفحة وراجع الإصدار الحالي.' }, { status: 409 })
    console.error('question bank PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تحديث سؤال بنك الأسئلة' }, { status: 500 })
  }
  })
}
