import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { audit, notify } from '@/lib/notify'
import { readStoredFile, storeFileBuffer } from '@/lib/storage'
import {
  getAcademicResearchRules,
  hashReviewToken,
  isAssignmentForCurrentSubmissionVersion,
  isReviewerConflictedWithAuthor,
  parseAndValidateRubricScores,
  parseStoredRubricScores,
  validateAcademicResearchFile,
  verdictThresholdError,
} from '@/lib/academic-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ token: string }> }

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const safeAscii = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'research-paper'
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

async function resolveAssignment(rawToken: string) {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 128) return null
  const tokenHash = hashReviewToken(rawToken)
  return db.academicResearchReviewAssignment.findUnique({
    where: { tokenHash },
    include: {
      reviewer: { select: { id: true, name: true, specialty: true, active: true, email: true, userId: true } },
      submission: {
        select: {
          id: true, title: true, titleEn: true, abstract: true, keywords: true, specialization: true,
          fileKey: true, fileName: true, mimeType: true, size: true, storageProvider: true,
          revisionNumber: true, reviewSpeed: true, status: true, createdAt: true, userId: true,
          user: { select: { email: true } },
        },
      },
    },
  })
}

// GET /api/research-review/[token] — عرض تفاصيل البحث للمحكّم أو تنزيل الملف (?download=1) أو تنزيل شهادة الشكر المرفوعة من الإدارة (?download=appreciation)
export async function GET(req: NextRequest, ctx: RouteContext) {
  try {
    const { token } = await ctx.params
    const assignment = await resolveAssignment(token)
    if (!assignment || assignment.submission.status === 'DELETED') {
      return NextResponse.json({ error: 'رابط التحكيم غير صحيح أو لم يعد متاحاً' }, { status: 404 })
    }
    if (assignment.status === 'REVOKED') {
      return NextResponse.json({ error: 'تم سحب دعوة التحكيم هذه من الإدارة' }, { status: 410 })
    }
    if (assignment.status === 'SUPERSEDED') {
      return NextResponse.json({ error: 'تم رفع نسخة أحدث من البحث، وهذه الدعوة خاصة بنسخة سابقة ولم تعد صالحة' }, { status: 410 })
    }
    if (assignment.status === 'PENDING' && assignment.expiresAt.getTime() < Date.now()) {
      return NextResponse.json({ error: 'انتهت صلاحية رابط التحكيم؛ يرجى التواصل مع الإدارة لتجديده' }, { status: 410 })
    }
    const matchesCurrentVersion = isAssignmentForCurrentSubmissionVersion(assignment.submission, assignment)
    if (assignment.status === 'PENDING' && !matchesCurrentVersion) {
      return NextResponse.json({ error: 'تغيّرت نسخة ملف البحث؛ هذه الدعوة خاصة بنسخة سابقة ولا يمكن تحكيم النسخة الجديدة عبرها' }, { status: 410 })
    }

    const downloadMode = req.nextUrl.searchParams.get('download')
    if (downloadMode === 'appreciation') {
      if (assignment.status !== 'SUBMITTED' || !assignment.appreciationCertFileKey) {
        return NextResponse.json({ error: 'شهادة الشكر والتقدير غير متاحة بعد؛ ترفعها الإدارة بتصميمها الرسمي بعد استلام التحكيم' }, { status: 404 })
      }
      const stored = await readStoredFile({
        provider: assignment.appreciationCertProvider || 'local',
        key: assignment.appreciationCertFileKey,
        mimeType: assignment.appreciationCertMime,
      })
      if (!stored) return NextResponse.json({ error: 'تعذر قراءة شهادة الشكر من التخزين' }, { status: 404 })
      const mimeType = String(assignment.appreciationCertMime || 'application/pdf').split(';')[0].trim().toLowerCase()
      const inline = req.nextUrl.searchParams.get('inline') === '1' && new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']).has(mimeType)
      return new NextResponse(new Uint8Array(stored.buffer), {
        headers: {
          'Content-Type': mimeType,
          'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', assignment.appreciationCertFileName || 'appreciation-certificate.pdf'),
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
          'Cache-Control': 'no-store',
        },
      })
    }

    if (downloadMode === '1') {
      // Only the version this assignment is bound to, and only while it is
      // still the submission's current file: the assignment stores the old
      // file key but no old name/type/provider, so serving that manuscript
      // after a newer revision would label it with the new version's data
      // (an old PDF as a new DOCX). A completed reviewer keeps the
      // appreciation certificate above, not a mislabelled manuscript.
      if (!matchesCurrentVersion) {
        return NextResponse.json({ error: 'تم رفع نسخة أحدث من البحث؛ ملف النسخة التي حكّمتها لم يعد متاحاً للتنزيل عبر هذا الرابط، وشهادة الشكر تبقى متاحة إن رفعتها الإدارة' }, { status: 410 })
      }
      const stored = await readStoredFile({
        provider: assignment.submission.storageProvider,
        key: assignment.submission.fileKey,
        mimeType: assignment.submission.mimeType,
      })
      if (!stored) return NextResponse.json({ error: 'تعذر قراءة ملف البحث من التخزين' }, { status: 404 })
      const inline = req.nextUrl.searchParams.get('inline') === '1' && assignment.submission.mimeType === 'application/pdf'
      return new NextResponse(new Uint8Array(stored.buffer), {
        headers: {
          'Content-Type': assignment.submission.mimeType,
          'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', assignment.submission.fileName),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      })
    }

    const rules = await getAcademicResearchRules(db)
    return NextResponse.json({
      reviewAcceptanceThreshold: rules.reviewAcceptanceThreshold,
      assignment: {
        id: assignment.id,
        status: assignment.status,
        verdict: assignment.verdict,
        notes: assignment.notes,
        rubricScores: parseStoredRubricScores(assignment.rubricScores),
        rubricTotal: assignment.rubricTotal,
        hasAppreciationCert: Boolean(assignment.appreciationCertFileKey),
        appreciationCertFileName: assignment.appreciationCertFileName,
        submissionRevision: assignment.submissionRevision,
        isCurrentVersion: matchesCurrentVersion,
        submittedAt: assignment.submittedAt,
        expiresAt: assignment.expiresAt,
        reviewerName: assignment.reviewer.name,
        reviewerSpecialty: assignment.reviewer.specialty,
      },
      submission: {
        id: assignment.submission.id,
        title: assignment.submission.title,
        titleEn: assignment.submission.titleEn,
        abstract: assignment.submission.abstract,
        keywords: assignment.submission.keywords,
        specialization: assignment.submission.specialization,
        fileName: assignment.submission.fileName,
        mimeType: assignment.submission.mimeType,
        size: assignment.submission.size,
        revisionNumber: assignment.submission.revisionNumber,
        reviewSpeed: assignment.submission.reviewSpeed,
        createdAt: assignment.submission.createdAt,
      },
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('research-review GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل بيانات التحكيم' }, { status: 500 })
  }
}

// POST /api/research-review/[token] — تسليم قرار التحكيم ودرجات المعايير الخمسة وملاحظات المحكّم وتقرير اختياري (مرتبط بنسخة الملف)
export async function POST(req: NextRequest, ctx: RouteContext) {
  try {
    const { token } = await ctx.params
    const assignment = await resolveAssignment(token)
    if (!assignment || assignment.submission.status === 'DELETED') {
      return NextResponse.json({ error: 'رابط التحكيم غير صحيح' }, { status: 404 })
    }
    if (assignment.status === 'REVOKED') {
      return NextResponse.json({ error: 'تم سحب دعوة التحكيم هذه' }, { status: 410 })
    }
    if (assignment.status === 'SUPERSEDED') {
      return NextResponse.json({ error: 'تم رفع نسخة أحدث من البحث؛ هذه الدعوة خاصة بنسخة سابقة ولم تعد صالحة' }, { status: 410 })
    }
    if (assignment.status === 'SUBMITTED') {
      return NextResponse.json({ error: 'تم تسليم قرار التحكيم مسبقاً عبر هذا الرابط' }, { status: 409 })
    }
    if (assignment.expiresAt.getTime() < Date.now()) {
      return NextResponse.json({ error: 'انتهت صلاحية رابط التحكيم' }, { status: 410 })
    }
    if (!isAssignmentForCurrentSubmissionVersion(assignment.submission, assignment)) {
      return NextResponse.json({ error: 'تغيّرت نسخة ملف البحث؛ لا يمكن تسليم قرار تحكيم على نسخة قديمة' }, { status: 409 })
    }
    // Re-checked at submission, not only at assignment: a reviewer stopped
    // since the invitation, or tied to the author since, cannot deliver.
    if (!assignment.reviewer.active) {
      return NextResponse.json({ error: 'تم إيقاف حساب المحكّم هذا من الإدارة؛ يرجى التواصل معها' }, { status: 410 })
    }
    if (isReviewerConflictedWithAuthor(assignment.reviewer, {
      userId: assignment.submission.userId,
      emails: [assignment.submission.user?.email],
    })) {
      return NextResponse.json({ error: 'تضارب مصالح: لا يمكن تحكيم بحث يخصك شخصياً', code: 'CONFLICT_OF_INTEREST' }, { status: 409 })
    }

    const contentType = String(req.headers.get('content-type') || '').toLowerCase()
    let verdict = ''
    let notes = ''
    let rawRubric: unknown = null
    let reportFile: File | null = null

    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData()
      verdict = String(form.get('verdict') || '').trim().toUpperCase()
      notes = String(form.get('notes') || '').trim().slice(0, 5000)
      const rubricField = form.get('rubricScores')
      if (typeof rubricField === 'string' && rubricField.trim()) rawRubric = rubricField
      const maybeFile = form.get('reportFile')
      if (maybeFile instanceof File && maybeFile.size > 0) reportFile = maybeFile
    } else {
      const body = await req.json().catch(() => ({}))
      verdict = String(body.verdict || '').trim().toUpperCase()
      notes = String(body.notes || '').trim().slice(0, 5000)
      if (body.rubricScores !== undefined && body.rubricScores !== null) rawRubric = body.rubricScores
    }

    if (!['APPROVED', 'REVISIONS_REQUIRED', 'REJECTED'].includes(verdict)) {
      return NextResponse.json({ error: 'اختر توصية التحكيم الصحيحة (قبول للنشر / تعديلات مطلوبة / رفض)' }, { status: 400 })
    }
    if (notes.length < 10) {
      return NextResponse.json({ error: 'يرجى كتابة ملاحظات وتقييم علمي واضح (10 أحرف على الأقل)' }, { status: 400 })
    }
    const parsedRubric = parseAndValidateRubricScores(rawRubric)
    if (!parsedRubric) {
      return NextResponse.json({ error: 'يرجى تقييم جميع المعايير العلمية الخمسة بدرجة واضحة من 1 إلى 10 قبل الإرسال' }, { status: 400 })
    }
    const rules = await getAcademicResearchRules(db)
    const thresholdError = verdictThresholdError(verdict, parsedRubric.total, rules.reviewAcceptanceThreshold)
    if (thresholdError) {
      return NextResponse.json({ error: thresholdError, code: 'VERDICT_SCORE_MISMATCH' }, { status: 400 })
    }

    let reportData: { key: string; safeName: string; mimeType: string; provider: string } | null = null
    if (reportFile) {
      const buf = Buffer.from(await reportFile.arrayBuffer())
      const valid = validateAcademicResearchFile(reportFile.name, reportFile.type, buf)
      if (!valid.ok) return NextResponse.json({ error: `تقرير التحكيم: ${valid.error}` }, { status: 400 })
      const stored = await storeFileBuffer({
        buffer: buf,
        fileName: valid.safeName,
        mimeType: valid.mimeType,
        namespace: 'private/academic-research/review-reports',
      })
      reportData = { key: stored.key, safeName: valid.safeName, mimeType: valid.mimeType, provider: stored.provider }
    }

    const saveResult = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AcademicResearchSubmission" WHERE id = ${assignment.submissionId} FOR UPDATE`
      const freshSub = await tx.academicResearchSubmission.findUnique({
        where: { id: assignment.submissionId },
        select: { id: true, revisionNumber: true, fileKey: true, status: true },
      })
      if (!freshSub || freshSub.status === 'DELETED') {
        return { error: 'البحث لم يعد متاحاً', status: 404 as const }
      }
      if (freshSub.status === 'REJECTED') return { error: 'أُغلق التحكيم لهذا البحث', status: 409 as const }
      if (freshSub.status === 'PUBLISHED') {
        return { error: 'تم نشر هذا البحث مسبقاً', status: 409 as const }
      }
      if (freshSub.status === 'REVISIONS_REQUIRED') {
        return { error: 'البحث بانتظار رفع نسخة معدّلة من الباحث حالياً', status: 409 as const }
      }
      if (!isAssignmentForCurrentSubmissionVersion(freshSub, assignment)) {
        return { error: 'تغيّرت نسخة ملف البحث أثناء المراجعة؛ يرجى طلب دعوة تحكيم جديدة للنسخة الحالية', status: 409 as const }
      }
      const updated = await tx.academicResearchReviewAssignment.updateMany({
        where: { id: assignment.id, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: {
          status: 'SUBMITTED',
          verdict,
          notes,
          rubricScores: parsedRubric ? JSON.stringify(parsedRubric.scores) : null,
          rubricTotal: parsedRubric ? parsedRubric.total : null,
          submittedAt: new Date(),
          ...(reportData ? {
            reportFileKey: reportData.key,
            reportFileName: reportData.safeName,
            reportMime: reportData.mimeType,
            reportProvider: reportData.provider,
          } : {}),
        },
      })
      if (updated.count === 0) {
        return { error: 'تم تسليم التحكيم مسبقاً أو تغيرت حالته', status: 409 as const }
      }
      return { ok: true as const }
    })

    if ('error' in saveResult) {
      return NextResponse.json({ error: saveResult.error }, { status: saveResult.status })
    }

    const verdictAr = verdict === 'APPROVED' ? 'توصية بالقبول والنشر' : verdict === 'REVISIONS_REQUIRED' ? 'توصية بإجراء تعديلات' : 'توصية بالرفض'
    const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
    for (const admin of admins) {
      await notify(
        admin.id,
        'ACADEMIC_RESEARCH',
        'وصلت نتيجة تحكيم بحث علمي',
        `سلّم المحكّم ${assignment.reviewer.name} نتيجة تحكيم البحث «${assignment.submission.title}» (النسخة #${assignment.submissionRevision}): ${verdictAr}${parsedRubric ? ` — الدرجة: ${parsedRubric.total}/50` : ''}.`,
        '/?view=admin&tab=academic-research',
      ).catch(() => {})
    }
    await audit(
      { name: `Reviewer: ${assignment.reviewer.name}` },
      'RESEARCH_REVIEW_SUBMITTED',
      'AcademicResearchReviewAssignment',
      assignment.id,
      `${assignment.submission.title} (النسخة #${assignment.submissionRevision}) — ${verdict}${parsedRubric ? ` — ${parsedRubric.total}/50` : ''}`,
    )

    return NextResponse.json({
      ok: true,
      verdict,
      verdictAr,
      submissionRevision: assignment.submissionRevision,
      rubricScores: parsedRubric?.scores || null,
      rubricTotal: parsedRubric?.total ?? null,
    })
  } catch (error) {
    console.error('research-review POST error:', error)
    return NextResponse.json({ error: 'تعذر حفظ قرار التحكيم' }, { status: 500 })
  }
}
