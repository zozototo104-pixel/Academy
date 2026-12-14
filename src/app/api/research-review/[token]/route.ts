import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { audit, notify } from '@/lib/notify'
import { readStoredFile, storeFileBuffer } from '@/lib/storage'
import { hashReviewToken, validateAcademicResearchFile } from '@/lib/academic-research'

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
      reviewer: { select: { id: true, name: true, specialty: true } },
      submission: {
        select: {
          id: true, title: true, titleEn: true, abstract: true, keywords: true, specialization: true,
          fileKey: true, fileName: true, mimeType: true, size: true, storageProvider: true,
          revisionNumber: true, status: true, createdAt: true,
        },
      },
    },
  })
}

// GET /api/research-review/[token] — عرض تفاصيل البحث للمحكّم أو تنزيل الملف (?download=1)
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
    if (assignment.status === 'PENDING' && assignment.expiresAt.getTime() < Date.now()) {
      return NextResponse.json({ error: 'انتهت صلاحية رابط التحكيم؛ يرجى التواصل مع الإدارة لتجديده' }, { status: 410 })
    }

    if (req.nextUrl.searchParams.get('download') === '1') {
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

    return NextResponse.json({
      assignment: {
        id: assignment.id,
        status: assignment.status,
        verdict: assignment.verdict,
        notes: assignment.notes,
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
        createdAt: assignment.submission.createdAt,
      },
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('research-review GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل بيانات التحكيم' }, { status: 500 })
  }
}

// POST /api/research-review/[token] — تسليم قرار التحكيم وملاحظات المحكّم وتقرير اختياري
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
    if (assignment.status === 'SUBMITTED') {
      return NextResponse.json({ error: 'تم تسليم قرار التحكيم مسبقاً عبر هذا الرابط' }, { status: 409 })
    }
    if (assignment.expiresAt.getTime() < Date.now()) {
      return NextResponse.json({ error: 'انتهت صلاحية رابط التحكيم' }, { status: 410 })
    }

    const contentType = String(req.headers.get('content-type') || '').toLowerCase()
    let verdict = ''
    let notes = ''
    let reportFile: File | null = null

    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData()
      verdict = String(form.get('verdict') || '').trim().toUpperCase()
      notes = String(form.get('notes') || '').trim().slice(0, 5000)
      const maybeFile = form.get('reportFile')
      if (maybeFile instanceof File && maybeFile.size > 0) reportFile = maybeFile
    } else {
      const body = await req.json().catch(() => ({}))
      verdict = String(body.verdict || '').trim().toUpperCase()
      notes = String(body.notes || '').trim().slice(0, 5000)
    }

    if (!['APPROVED', 'REVISIONS_REQUIRED', 'REJECTED'].includes(verdict)) {
      return NextResponse.json({ error: 'اختر توصية التحكيم الصحيحة (قبول للنشر / تعديلات مطلوبة / رفض)' }, { status: 400 })
    }
    if (notes.length < 10) {
      return NextResponse.json({ error: 'يرجى كتابة ملاحظات وتقييم علمي واضح (10 أحرف على الأقل)' }, { status: 400 })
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

    const updated = await db.academicResearchReviewAssignment.updateMany({
      where: { id: assignment.id, status: 'PENDING' },
      data: {
        status: 'SUBMITTED',
        verdict,
        notes,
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
      return NextResponse.json({ error: 'تم تسليم التحكيم مسبقاً أو تغيرت حالته' }, { status: 409 })
    }

    const verdictAr = verdict === 'APPROVED' ? 'توصية بالقبول والنشر' : verdict === 'REVISIONS_REQUIRED' ? 'توصية بإجراء تعديلات' : 'توصية بالرفض'
    const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
    for (const admin of admins) {
      await notify(
        admin.id,
        'ACADEMIC_RESEARCH',
        'وصلت نتيجة تحكيم بحث علمي',
        `سلّم المحكّم ${assignment.reviewer.name} نتيجة تحكيم البحث «${assignment.submission.title}»: ${verdictAr}.`,
        'admin',
      ).catch(() => {})
    }
    await audit(
      { name: `Reviewer: ${assignment.reviewer.name}` },
      'RESEARCH_REVIEW_SUBMITTED',
      'AcademicResearchReviewAssignment',
      assignment.id,
      `${assignment.submission.title} — ${verdict}`,
    )

    return NextResponse.json({ ok: true, verdict, verdictAr })
  } catch (error) {
    console.error('research-review POST error:', error)
    return NextResponse.json({ error: 'تعذر حفظ قرار التحكيم' }, { status: 500 })
  }
}
