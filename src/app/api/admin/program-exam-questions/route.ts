import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { notify } from '@/lib/notify'
import { emailExamPublished } from '@/lib/mailer'
import { getSetting } from '@/lib/settings'
import { cognitivePolicyArabicMessage, validateCognitiveDistribution } from '@/lib/exam-cognitive-policy'
import { validateProgramExamPublicationReadiness } from '@/lib/program-exam-publication-readiness'
import { lockProgramExamAssembly, staleDraftQuestionSourceCount } from '@/lib/program-exam-current-book-scope'
import type { Prisma } from '@prisma/client'
import {
  detectDistractorRationaleContradictions,
  detectExamDistractorRationaleContradictions,
  serializeDistractorRationalesSafe,
} from '@/lib/distractor-rationale-consistency'

const REQUIRED_PUBLISHED_QUESTIONS = 80

// مجموع الامتحان المخزّن يعني دائماً مجموع نقاط الأسئلة المنشورة — نفس
// صيغة فعل النشر في هذا الملف — فيُعاد حسابه كلما تغيّرت نقاط سؤال أو
// حالته (تعديل/اعتماد/رفض/حذف)، وإلا انحرف عن مجموع التصحيح الفعلي.
async function publishedTotalPoints(examId: string): Promise<number> {
  const published = await db.programQuestion.findMany({ where: { examId, status: 'PUBLISHED' }, select: { points: true } })
  return published.reduce((s, q) => s + (Number(q.points) || 0), 0)
}
const VALID_SKILLS = new Set(['UNDERSTAND', 'APPLY', 'ANALYZE', 'EVALUATE'])
const VALID_DIFFICULTIES = new Set(['EASY', 'MEDIUM', 'ADVANCED'])

function cleanInternalExamMeta(value: unknown, max = 4000): string {
  return String(value || '')
    .replace(/\u0000/g, ' ')
    .replace(/[«"]?\s*\[\s*(?:CONCEPT|THEORY|METHOD|CASE|DEFINITION|QUESTION_SEED|SUMMARY)\s*(?:\|\s*(?:أهمية|اهمية)\s*\d{1,3})?\s*\]\s*[»"]?/giu, '')
    .replace(/\b(?:CONCEPT|THEORY|METHOD|CASE|DEFINITION|QUESTION_SEED|SUMMARY)\b\s*\|\s*(?:أهمية|اهمية)\s*\d{1,3}/giu, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s:：\-–—،؛]+|[\s:：\-–—،؛]+$/gu, '')
    .trim()
    .slice(0, max)
}

function cleanOptions(value: string | null): string | null {
  if (!value) return null
  try {
    const arr = JSON.parse(value)
    if (!Array.isArray(arr)) return value
    const cleaned = arr.map((o) => cleanInternalExamMeta(o, 500)).filter(Boolean)
    return cleaned.length ? JSON.stringify(cleaned) : value
  } catch {
    return value
  }
}

function parseJsonArray(value: string | null): any[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function cleanJsonArray(value: unknown, maxItems = 12): string | null {
  if (!Array.isArray(value)) return null
  const cleaned = value
    .map((item) => {
      if (typeof item === 'string') return cleanInternalExamMeta(item, 300)
      if (!item || typeof item !== 'object') return null
      const obj: any = {}
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        if (k === 'optionIndex' || k === 'index') obj.optionIndex = Number(v)
        else obj[k] = cleanInternalExamMeta(v, 500)
      }
      return Object.keys(obj).length ? obj : null
    })
    .filter(Boolean)
    .slice(0, maxItems)
  return cleaned.length ? JSON.stringify(cleaned) : null
}

// ===== 12.2 المراجعة البشرية للأسئلة المولدة بالذكاء الاصطناعي (Human-in-the-loop) =====
// GET ?examId= → كل الأسئلة مع إجاباتها النموذجية (للإدارة فقط)
// PATCH → تعديل سؤال / اعتماد / رفض / حذف سؤال
// POST { examId, action: 'APPROVE_ALL' } → اعتماد الكل ونشر الامتحان للطلاب

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const examId = req.nextUrl.searchParams.get('examId')
    if (!examId) return NextResponse.json({ error: 'معرف الاختبار مطلوب' }, { status: 400 })

    const exam = await db.programExam.findUnique({
      where: { id: examId },
      include: { questions: { orderBy: { order: 'asc' } } },
    })
    if (!exam) return NextResponse.json({ error: 'الاختبار غير موجود' }, { status: 404 })

    return NextResponse.json({
      exam: { id: exam.id, title: exam.title, status: exam.status, semester: exam.semester, generatedBy: exam.generatedBy },
      questions: exam.questions.map((q) => ({
        id: q.id,
        order: q.order,
        type: q.type,
        text: cleanInternalExamMeta(q.text, 3000),
        options: q.options ? JSON.parse(cleanOptions(q.options) || q.options) : null,
        correctAnswer: q.correctAnswer,
        modelAnswer: q.modelAnswer ? cleanInternalExamMeta(q.modelAnswer, 4000) : q.modelAnswer,
        sourceEvidence: q.sourceEvidence ? cleanInternalExamMeta(q.sourceEvidence, 2500) : q.sourceEvidence,
        sourceBookTitle: q.sourceBookTitle,
        sourceChapter: q.sourceChapter,
        sourceLocator: q.sourceLocator,
        cognitiveSkill: q.cognitiveSkill,
        difficulty: q.difficulty,
        correctRationale: q.correctRationale,
        distractorRationales: parseJsonArray(q.distractorRationales),
        distractorRationaleIssues: detectDistractorRationaleContradictions(q).reasons,
        qualityFlags: parseJsonArray(q.qualityFlags),
        reviewNotes: q.reviewNotes,
        points: q.points,
        status: q.status,
      })),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin exam questions GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الأسئلة' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const {
      questionId,
      action,
      text,
      options,
      correctAnswer,
      modelAnswer,
      sourceEvidence,
      sourceBookTitle,
      sourceChapter,
      sourceLocator,
      cognitiveSkill,
      difficulty,
      correctRationale,
      distractorRationales,
      qualityFlags,
      reviewNotes,
      rejectedReason,
      points,
      overrideDistractorRationale,
      overrideReason,
    } = await req.json()
    if (!questionId || !action) return NextResponse.json({ error: 'بيانات غير مكتملة' }, { status: 400 })

    const existing = await db.programQuestion.findUnique({ where: { id: questionId }, include: { exam: { select: { id: true, title: true } } } })
    if (!existing) return NextResponse.json({ error: 'السؤال غير موجود' }, { status: 404 })

    if (action === 'EDIT') {
      const data: any = {}
      if (text != null && String(text).trim()) data.text = cleanInternalExamMeta(text, 3000)
      if (options != null) {
        const opts = (Array.isArray(options) ? options : []).map((o: any) => cleanInternalExamMeta(o, 500)).filter(Boolean)
        if (opts.length >= 2) data.options = JSON.stringify(opts)
      }
      if (correctAnswer != null) data.correctAnswer = String(correctAnswer)
      if (modelAnswer != null) data.modelAnswer = cleanInternalExamMeta(modelAnswer, 4000)
      if (sourceEvidence != null) data.sourceEvidence = cleanInternalExamMeta(sourceEvidence, 2500)
      if (sourceBookTitle != null) data.sourceBookTitle = cleanInternalExamMeta(sourceBookTitle, 300)
      if (sourceChapter != null) data.sourceChapter = cleanInternalExamMeta(sourceChapter, 180)
      if (sourceLocator != null) data.sourceLocator = cleanInternalExamMeta(sourceLocator, 500)
      if (cognitiveSkill != null && VALID_SKILLS.has(String(cognitiveSkill))) data.cognitiveSkill = String(cognitiveSkill)
      if (difficulty != null && VALID_DIFFICULTIES.has(String(difficulty))) data.difficulty = String(difficulty)
      if (correctRationale != null) data.correctRationale = cleanInternalExamMeta(correctRationale, 1200)
      if (distractorRationales !== undefined) {
        const serialized = serializeDistractorRationalesSafe(distractorRationales)
        if (!serialized.ok) return NextResponse.json({ error: serialized.error }, { status: 400 })
        data.distractorRationales = serialized.value
      }
      if (qualityFlags != null) data.qualityFlags = cleanJsonArray(qualityFlags, 12)
      if (reviewNotes != null) data.reviewNotes = cleanInternalExamMeta(reviewNotes, 1500)
      if (points != null && Number(points) > 0) data.points = Math.max(1, Math.min(50, Math.round(Number(points))))
      await db.programQuestion.update({ where: { id: questionId }, data })
      await db.programExam.update({ where: { id: existing.exam.id }, data: { totalPoints: await publishedTotalPoints(existing.exam.id) } }).catch(() => {})
      await audit({ id: admin.id, name: admin.name }, 'EDIT_EXAM_QUESTION', 'ProgramQuestion', questionId, existing.exam.title)
      return NextResponse.json({ ok: true })
    }

    if (action === 'APPROVE' || action === 'REJECT') {
      let rationaleOverrideDetail: string | null = null
      if (action === 'APPROVE') {
        const rationaleCheck = detectDistractorRationaleContradictions(existing)
        if (!rationaleCheck.ok) {
          const cleanOverrideReason = cleanInternalExamMeta(overrideReason, 1000)
          if (overrideDistractorRationale !== true || cleanOverrideReason.length < 8) {
            return NextResponse.json(
              {
                error: 'يوجد تناقض بين تبرير الخيارات الخاطئة والإجابة الصحيحة. صحّح التبرير أو اعتمد السؤال بتعليل إداري مكتوب (8 أحرف على الأقل).',
                details: rationaleCheck.reasons,
                code: 'DISTRACTOR_RATIONALE_CONTRADICTION',
              },
              { status: 409 },
            )
          }
          rationaleOverrideDetail = `${cleanOverrideReason} — ${rationaleCheck.reasons.join(' | ')}`
        }
      }
      const approveData = action === 'APPROVE'
        ? {
            status: 'PUBLISHED',
            text: cleanInternalExamMeta(existing.text, 3000),
            options: cleanOptions(existing.options),
            modelAnswer: existing.modelAnswer ? cleanInternalExamMeta(existing.modelAnswer, 4000) : existing.modelAnswer,
            sourceEvidence: existing.sourceEvidence ? cleanInternalExamMeta(existing.sourceEvidence, 2500) : existing.sourceEvidence,
            approvedBy: admin.id,
            approvedAt: new Date(),
            rejectedReason: null,
          }
        : {
            status: 'REJECTED',
            rejectedReason: rejectedReason ? cleanInternalExamMeta(rejectedReason, 1000) : 'رفض إداري أثناء مراجعة الامتحان',
          }
      if (rationaleOverrideDetail) {
        // Atomic commit: if mandatory override audit insert fails, rollback the question approval.
        await db.$transaction(async (tx) => {
          await tx.programQuestion.update({
            where: { id: questionId },
            data: approveData,
          })
          await tx.auditLog.create({
            data: {
              actorId: admin.id || null,
              actorName: admin.name || 'النظام',
              action: 'OVERRIDE_DISTRACTOR_RATIONALE',
              entity: 'ProgramQuestion',
              entityId: questionId,
              details: rationaleOverrideDetail,
            },
          })
        })
      } else {
        await db.programQuestion.update({
          where: { id: questionId },
          data: approveData,
        })
      }
      await db.programExam.update({ where: { id: existing.exam.id }, data: { totalPoints: await publishedTotalPoints(existing.exam.id) } }).catch(() => {})
      await audit(
        { id: admin.id, name: admin.name },
        action === 'APPROVE' ? 'APPROVE_EXAM_QUESTION' : 'REJECT_EXAM_QUESTION',
        'ProgramQuestion',
        questionId,
        existing.exam.title
      )
      return NextResponse.json({ ok: true })
    }

    if (action === 'DELETE') {
      const examId = existing.exam.id
      await db.programQuestion.delete({ where: { id: questionId } })

      // إعادة ترتيب الأسئلة بعد الحذف حتى تبقى القائمة نظيفة ومتسلسلة للإدارة والطلاب
      const remaining = await db.programQuestion.findMany({
        where: { examId },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true, points: true },
      })
      for (let i = 0; i < remaining.length; i++) {
        await db.programQuestion.update({ where: { id: remaining[i].id }, data: { order: i + 1 } })
      }
      const totalPoints = await publishedTotalPoints(examId)
      await db.programExam.update({
        where: { id: examId },
        data: {
          totalPoints,
          durationMin: remaining.length > 0 ? Math.max(120, Math.min(240, Math.round(remaining.length * 2))) : 120,
        },
      })

      await audit({ id: admin.id, name: admin.name }, 'DELETE_EXAM_QUESTION', 'ProgramQuestion', questionId, existing.exam.title)
      return NextResponse.json({ ok: true, remaining: remaining.length, totalPoints })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin exam questions PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تنفيذ الإجراء' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    const { examId, action } = body
    const overrideCognitivePolicy = body?.overrideCognitivePolicy === true
    const overrideDistractorRationale = body?.overrideDistractorRationale === true
    const overrideReason = cleanInternalExamMeta(body?.overrideReason, 1000)
    if (!examId || action !== 'APPROVE_ALL') return NextResponse.json({ error: 'بيانات غير مكتملة' }, { status: 400 })

    const exam = await db.programExam.findUnique({
      where: { id: examId },
      include: { program: { select: { category: true, titleAr: true } }, questions: { select: { id: true, status: true } } },
    })
    if (!exam) return NextResponse.json({ error: 'الاختبار غير موجود' }, { status: 404 })

    const publicationCandidates = await db.programQuestion.findMany({ where: { examId, status: { not: 'REJECTED' } } })
    const missingOpenAnswers = publicationCandidates.filter((q) => ['ESSAY', 'SHORT'].includes(q.type) && !String(q.modelAnswer || '').trim()).length
    if (missingOpenAnswers > 0) return NextResponse.json({ error: `لا يمكن نشر الامتحان: ${missingOpenAnswers} سؤالاً مقالي/قصير بلا إجابة نموذجية.` }, { status: 400 })
    const readinessErrors = validateProgramExamPublicationReadiness(publicationCandidates, exam.program?.category, exam.generatedBy)
    if (readinessErrors.length > 0) {
      return NextResponse.json(
        {
          error: 'لا يمكن نشر الامتحان قبل اكتمال معايير مصنع الامتحانات الأكاديمي',
          details: readinessErrors,
        },
        { status: 400 }
      )
    }

    const [lowMaxRaw, highMinRaw] = await Promise.all([
      getSetting('EXAM_LOW_SKILL_MAX_PERCENT').catch(() => '50'),
      getSetting('PROGRAM_EXAM_HIGH_SKILL_MIN_PERCENT').catch(() => '20'),
    ])
    const cognitive = validateCognitiveDistribution(publicationCandidates, 'PROGRAM', {
      lowMaxPercent: Number(lowMaxRaw || 50) || 50,
      programHighMinPercent: Number(highMinRaw || 20) || 20,
    })
    if (!cognitive.ok) {
      if (!overrideCognitivePolicy || overrideReason.length < 8) {
        return NextResponse.json(
          { error: cognitivePolicyArabicMessage(cognitive), details: cognitive.details, code: 'COGNITIVE_DISTRIBUTION_FAILED' },
          { status: 409 }
        )
      }
      await audit({ id: admin.id, name: admin.name }, 'OVERRIDE_COGNITIVE_DISTRIBUTION', 'ProgramExam', examId, `${overrideReason} — ${cognitive.details.join(' | ')}`)
    }

    let rationaleOverrideDetail: string | null = null
    const rationaleAudit = detectExamDistractorRationaleContradictions(publicationCandidates)
    if (!rationaleAudit.ok) {
      if (!overrideDistractorRationale || overrideReason.length < 8) {
        return NextResponse.json(
          {
            error: 'توجد أسئلة تحتوي على تناقض بين تبرير الخيارات الخاطئة والإجابة الصحيحة. راجعها أو أكمل الاعتماد بتعليل إداري مكتوب (8 أحرف على الأقل).',
            details: rationaleAudit.details,
            code: 'DISTRACTOR_RATIONALE_CONTRADICTION',
          },
          { status: 409 },
        )
      }
      rationaleOverrideDetail = `${overrideReason} — ${rationaleAudit.details.join(' | ')}`
    }

    // اعتماد كل الأسئلة المعلقة بعد تنظيف أي تسميات تقنية تسربت من بنك المعرفة.
    const pendingQuestions = await db.programQuestion.findMany({
      where: { examId, status: 'PENDING_REVIEW' },
      select: { id: true, text: true, options: true, modelAnswer: true, sourceEvidence: true },
    })
    const requiredPublished = exam.generatedBy === 'QUESTION_BANK' ? 5 : REQUIRED_PUBLISHED_QUESTIONS
    const willBePublished = publicationCandidates.filter((q) => q.status === 'PUBLISHED' || q.status === 'PENDING_REVIEW')
    if (willBePublished.length < requiredPublished) {
      return NextResponse.json(
        { error: `عدد الأسئلة المعتمدة (${willBePublished.length}) لا يكفي لنشر الامتحان الكامل — المطلوب ${requiredPublished} سؤالاً. استخدم استكمال التوليد قبل النشر.` },
        { status: 400 }
      )
    }
    const plannedTotalPoints = willBePublished.reduce((s, q) => s + q.points, 0)
    if (willBePublished.length <= 0 || plannedTotalPoints <= 0) {
      return NextResponse.json(
        { error: 'لا يمكن نشر الامتحان قبل وجود أسئلة منشورة بمجموع علامات أكبر من صفر.', code: 'EXAM_HAS_NO_QUESTIONS' },
        { status: 409 }
      )
    }

    type PublicationDb = Pick<Prisma.TransactionClient, 'programExam' | 'programQuestion' | 'auditLog'>
    const writePublication = async (client: PublicationDb, pending: typeof pendingQuestions) => {
      for (const q of pending) {
        await client.programQuestion.update({
          where: { id: q.id },
          data: {
            status: 'PUBLISHED',
            text: cleanInternalExamMeta(q.text, 3000),
            options: cleanOptions(q.options),
            modelAnswer: q.modelAnswer ? cleanInternalExamMeta(q.modelAnswer, 4000) : q.modelAnswer,
            sourceEvidence: q.sourceEvidence ? cleanInternalExamMeta(q.sourceEvidence, 2500) : q.sourceEvidence,
            approvedBy: admin.id,
            approvedAt: new Date(),
            rejectedReason: null,
          },
        })
      }
      const publishedQuestions = await client.programQuestion.findMany({ where: { examId, status: 'PUBLISHED' }, select: { points: true } })
      const totalPoints = publishedQuestions.reduce((sum, q) => sum + q.points, 0)
      const totalQ = publishedQuestions.length
      await client.programExam.update({
        where: { id: examId },
        data: {
          status: 'READY',
          totalPoints,
          durationMin: Math.max(120, Math.min(240, Math.round(totalQ * 2))),
        },
      })
      if (rationaleOverrideDetail) {
        // Keep the existing mandatory override audit in the same transaction.
        await client.auditLog.create({
          data: {
            actorId: admin.id || null,
            actorName: admin.name || 'النظام',
            action: 'OVERRIDE_DISTRACTOR_RATIONALE',
            entity: 'ProgramExam',
            entityId: examId,
            details: rationaleOverrideDetail,
          },
        })
      }
      return { ok: true as const, count: pending.length, totalQ }
    }

    const verifyDraftSources = exam.generatedBy === 'AI' && exam.status !== 'READY'
    const publication = verifyDraftSources || rationaleOverrideDetail
      ? await db.$transaction(async tx => {
        if (!verifyDraftSources) return writePublication(tx, pendingQuestions)
        await lockProgramExamAssembly(tx, examId)
        await tx.$queryRaw`SELECT id FROM "ProgramExam" WHERE id = ${examId} FOR UPDATE`
        const state = await tx.programExam.findUnique({ where: { id: examId }, select: { status: true, generatedBy: true, semester: true, programId: true } })
        if (!state || state.status !== exam.status || state.generatedBy !== exam.generatedBy ||
            state.semester !== exam.semester || state.programId !== exam.programId) {
          return { ok: false as const, rejected: NextResponse.json({ error: 'تغيّر الامتحان أثناء المراجعة. حدّث الصفحة ثم أعد المراجعة.', code: 'PROGRAM_EXAM_DRAFT_CHANGED' }, { status: 409 }) }
        }
        await tx.$queryRaw`SELECT id FROM "ProgramQuestion" WHERE "examId" = ${examId} ORDER BY id FOR UPDATE`
        const fresh = await tx.programQuestion.findMany({ where: { examId, status: { not: 'REJECTED' } } })
        const reviewed = new Map(publicationCandidates.map(question => [question.id, JSON.stringify(question)]))
        if (fresh.length !== reviewed.size || fresh.some(question => reviewed.get(question.id) !== JSON.stringify(question))) {
          return { ok: false as const, rejected: NextResponse.json({ error: 'تغيّرت أسئلة الامتحان أثناء المراجعة. حدّث الصفحة ثم أعد المراجعة.', code: 'PROGRAM_EXAM_DRAFT_CHANGED' }, { status: 409 }) }
        }
        const stale = await staleDraftQuestionSourceCount(tx, exam.programId, exam.semester, fresh)
        if (stale > 0) {
          return { ok: false as const, rejected: NextResponse.json({
            error: `${stale} من أسئلة الامتحان مرتبطة بمصدر كتاب سابق أو غير صالح. راجعها قبل النشر.`,
            code: 'PROGRAM_EXAM_BOOK_SOURCE_CHANGED',
          }, { status: 409 }) }
        }
        return writePublication(tx, fresh.filter(question => question.status === 'PENDING_REVIEW'))
      }, { maxWait: 15_000, timeout: 20_000 })
      : await writePublication(db, pendingQuestions)
    if (!publication.ok) return publication.rejected
    const result = publication
    const { totalQ } = result
    const publishedExam = await db.programExam.findUnique({
      where: { id: examId },
      select: { id: true, status: true, totalPoints: true, durationMin: true },
    })

    await audit(
      { id: admin.id, name: admin.name },
      'PUBLISH_PROGRAM_EXAM',
      'ProgramExam',
      examId,
      `اعتماد ونشر ${totalQ} سؤالاً (${result.count} سؤالاً اعتمدت الآن)`
    )

    // إشعار الطلاب اختياري ولا يجوز أن يفشل اعتماد الامتحان إذا تعطّل البريد أو جدول الإشعارات.
    let notified = 0
    try {
      const enrolled = await db.enrollment.findMany({
        where: { programId: exam.programId, status: { in: ['ACTIVE', 'COMPLETED'] } },
        select: {
          userId: true,
          user: { select: { email: true, name: true } },
        },
      })
      notified = enrolled.length
      const semesterLabel = exam.semester === 2 ? 'الفصل الثاني' : 'الفصل الأول'
      const examDuration = Math.max(120, Math.min(240, Math.round(totalQ * 2)))
      Promise.allSettled(enrolled.map(async (en) => {
        await notify(
          en.userId,
          'GENERAL',
          `امتحان ${semesterLabel} متاح الآن`,
          `اعتمدت الإدارة أسئلة «${exam.title}» ونشرتها: ${totalQ} سؤالاً متنوعاً ومدة ${examDuration} دقيقة. راجع الكتب المقررة ثم ابدأ من بوابة الطالب.`,
          'dashboard'
        )
        if (en.user?.email) {
          await emailExamPublished(en.user.email, en.user.name, exam.title, totalQ, examDuration)
        }
      })).catch((err) => console.error('exam publish notifications failed:', err))
    } catch (notifyErr) {
      console.error('exam publish notification lookup failed:', notifyErr)
    }

    return NextResponse.json({ ok: true, published: totalQ, approvedNow: result.count, notified, exam: publishedExam })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin exam questions POST error:', e)
    return NextResponse.json({ error: 'تعذر اعتماد الأسئلة' }, { status: 500 })
  }
}
