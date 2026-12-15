import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { readStoredFile, storeFileBuffer } from '@/lib/storage'
import { readLegacyCertificateStoredFile } from '@/lib/legacy-certificate-files'
import { validateIdCardFile } from '@/lib/academic-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const safeAscii = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'document'
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

// GET /api/admin/academic-research/files?kind=SUBMISSION|COMMITTEE_PROOF|REVIEW_REPORT|ID_CARD|CERT|PUB_CERT&id=...
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const kind = String(req.nextUrl.searchParams.get('kind') || '').toUpperCase()
    const id = String(req.nextUrl.searchParams.get('id') || '').trim()
    const inline = req.nextUrl.searchParams.get('inline') === '1'
    if (!kind || !id) return NextResponse.json({ error: 'معاملات التحميل ناقصة' }, { status: 400 })

    let stored: { buffer: Buffer; mimeType: string } | null = null
    let fileName = 'document'
    let mimeType = 'application/octet-stream'

    if (kind === 'SUBMISSION') {
      const sub = await db.academicResearchSubmission.findUnique({ where: { id } })
      if (!sub) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      stored = await readStoredFile({ provider: sub.storageProvider, key: sub.fileKey, mimeType: sub.mimeType })
      fileName = sub.fileName
      mimeType = sub.mimeType
    } else if (kind === 'COMMITTEE_PROOF') {
      const sub = await db.academicResearchSubmission.findUnique({ where: { id } })
      if (!sub?.committeeProofFileKey) return NextResponse.json({ error: 'ملف إثبات لجنة التحكيم غير موجود' }, { status: 404 })
      stored = await readStoredFile({ provider: sub.committeeProofProvider || 'local', key: sub.committeeProofFileKey, mimeType: sub.committeeProofMime })
      fileName = sub.committeeProofFileName || 'committee-proof'
      mimeType = sub.committeeProofMime || 'application/octet-stream'
    } else if (kind === 'PUB_CERT') {
      const sub = await db.academicResearchSubmission.findUnique({ where: { id } })
      if (!sub?.pubCertFileKey) return NextResponse.json({ error: 'شهادة النشر/التحكيم غير موجودة' }, { status: 404 })
      stored = await readStoredFile({ provider: sub.pubCertProvider || 'local', key: sub.pubCertFileKey, mimeType: sub.pubCertMime })
      fileName = sub.pubCertFileName || 'publication-certificate.pdf'
      mimeType = sub.pubCertMime || 'application/pdf'
    } else if (kind === 'REVIEW_REPORT') {
      const assign = await db.academicResearchReviewAssignment.findUnique({ where: { id } })
      if (!assign?.reportFileKey) return NextResponse.json({ error: 'تقرير المحكّم غير موجود' }, { status: 404 })
      stored = await readStoredFile({ provider: assign.reportProvider || 'local', key: assign.reportFileKey, mimeType: assign.reportMime })
      fileName = assign.reportFileName || 'review-report'
      mimeType = assign.reportMime || 'application/octet-stream'
    } else if (kind === 'REVIEWER_CERT') {
      const assign = await db.academicResearchReviewAssignment.findUnique({ where: { id } })
      if (!assign?.appreciationCertFileKey) return NextResponse.json({ error: 'شهادة شكر المحكّم غير مرفوعة بعد' }, { status: 404 })
      stored = await readStoredFile({ provider: assign.appreciationCertProvider || 'local', key: assign.appreciationCertFileKey, mimeType: assign.appreciationCertMime })
      fileName = assign.appreciationCertFileName || 'reviewer-appreciation-cert.pdf'
      mimeType = assign.appreciationCertMime || 'application/pdf'
    } else if (kind === 'ID_CARD') {
      const profile = await db.academicResearcherProfile.findUnique({ where: { id } })
      if (!profile?.idCardFileKey) return NextResponse.json({ error: 'كارنيه الباحث غير مرفوع بعد' }, { status: 404 })
      stored = await readStoredFile({ provider: profile.idCardProvider || 'local', key: profile.idCardFileKey, mimeType: profile.idCardMime })
      fileName = profile.idCardFileName || 'researcher-card'
      mimeType = profile.idCardMime || 'application/octet-stream'
    } else if (kind === 'CERT') {
      const profile = await db.academicResearcherProfile.findUnique({ where: { id }, include: { certificate: true } })
      const cert = profile?.certificate
      if (!cert?.stampedFileKey) return NextResponse.json({ error: 'شهادة الباحث غير مرفوعة بعد' }, { status: 404 })
      stored = await readLegacyCertificateStoredFile(cert.stampedFileKey, 'application/pdf')
      fileName = `${cert.serial}-stamped.pdf`
      mimeType = 'application/pdf'
    } else {
      return NextResponse.json({ error: 'نوع الملف غير مدعوم' }, { status: 400 })
    }

    if (!stored) return NextResponse.json({ error: 'تعذر قراءة الملف من التخزين' }, { status: 404 })
    const allowInline = inline && (mimeType === 'application/pdf' || mimeType.startsWith('image/'))
    return new NextResponse(new Uint8Array(stored.buffer), {
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': contentDisposition(allowInline ? 'inline' : 'attachment', fileName),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin academic-research files GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل الملف' }, { status: 500 })
  }
}

// POST /api/admin/academic-research/files — رفع كارنيه الباحث (ID_CARD) أو شهادة النشر/التحكيم (PUB_CERT) أو شهادة شكر المحكّم (REVIEWER_CERT) بتصميم الأكاديمية الخارجي
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const actor = { id: admin.id, name: admin.name || admin.email || 'Admin' }
    const form = await req.formData()
    const kind = String(form.get('kind') || '').toUpperCase()
    const targetId = String(form.get('id') || '').trim()
    const file = form.get('file')

    if (!targetId) return NextResponse.json({ error: 'المعرّف مطلوب' }, { status: 400 })
    if (!(file instanceof File)) return NextResponse.json({ error: 'يرجى اختيار ملف للرفع' }, { status: 400 })
    const buffer = Buffer.from(await file.arrayBuffer())
    const validation = validateIdCardFile(file.name, file.type, buffer)
    if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 })

    if (kind === 'ID_CARD') {
      const profile = await db.academicResearcherProfile.findUnique({ where: { id: targetId } })
      if (!profile || profile.status === 'DELETED') return NextResponse.json({ error: 'ملف الباحث غير موجود' }, { status: 404 })
      const stored = await storeFileBuffer({
        buffer,
        fileName: validation.safeName,
        mimeType: validation.mimeType,
        namespace: 'private/academic-research/id-cards',
      })
      const updated = await db.academicResearcherProfile.update({
        where: { id: profile.id },
        data: {
          idCardFileKey: stored.key,
          idCardFileName: validation.safeName,
          idCardMime: validation.mimeType,
          idCardProvider: stored.provider,
          idCardUploadedAt: new Date(),
        },
      })
      await notify(profile.userId, 'ACADEMIC_RESEARCH', 'تم رفع كارنيه الباحث الأكاديمي', 'أصبح كارنيه الباحث الأكاديمي جاهزاً للاطلاع والتحميل من صفحة الباحث الأكاديمي.', '/?view=dashboard&tab=researcher').catch(() => {})
      await audit(actor, 'RESEARCHER_ID_CARD_UPLOADED', 'AcademicResearcherProfile', profile.id, `${profile.fullName} — ${validation.safeName}`)
      return NextResponse.json({ ok: true, researcher: updated })
    }

    if (kind === 'PUB_CERT') {
      const submission = await db.academicResearchSubmission.findUnique({ where: { id: targetId } })
      if (!submission || submission.status === 'DELETED') return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      const stored = await storeFileBuffer({
        buffer,
        fileName: validation.safeName,
        mimeType: validation.mimeType,
        namespace: 'private/academic-research/pub-certs',
      })
      const updated = await db.academicResearchSubmission.update({
        where: { id: submission.id },
        data: {
          pubCertFileKey: stored.key,
          pubCertFileName: validation.safeName,
          pubCertMime: validation.mimeType,
          pubCertProvider: stored.provider,
        },
      })
      await notify(submission.userId, 'ACADEMIC_RESEARCH', 'تم رفع شهادة نشر/تحكيم البحث', `أصبحت شهادة البحث «${submission.title}» متاحة للتحميل من صفحة الباحث الأكاديمي.`, '/?view=dashboard&tab=researcher').catch(() => {})
      await audit(actor, 'RESEARCH_PUB_CERT_UPLOADED', 'AcademicResearchSubmission', submission.id, `${submission.title} — ${validation.safeName}`)
      return NextResponse.json({ ok: true, submission: updated })
    }

    if (kind === 'REVIEWER_CERT') {
      const assignment = await db.academicResearchReviewAssignment.findUnique({
        where: { id: targetId },
        include: {
          reviewer: { select: { name: true, email: true } },
          submission: { select: { title: true } },
        },
      })
      if (!assignment) return NextResponse.json({ error: 'تكليف التحكيم غير موجود' }, { status: 404 })
      if (assignment.status !== 'SUBMITTED') {
        return NextResponse.json({ error: 'يمكن رفع شهادة شكر المحكّم بعد تسليمه لقرار التحكيم فقط' }, { status: 409 })
      }
      const stored = await storeFileBuffer({
        buffer,
        fileName: validation.safeName,
        mimeType: validation.mimeType,
        namespace: 'private/academic-research/reviewer-certs',
      })
      const updated = await db.academicResearchReviewAssignment.update({
        where: { id: assignment.id },
        data: {
          appreciationCertFileKey: stored.key,
          appreciationCertFileName: validation.safeName,
          appreciationCertMime: validation.mimeType,
          appreciationCertProvider: stored.provider,
        },
      })
      if (assignment.reviewer.email) {
        await import('@/lib/mailer')
          .then((m) => m.emailReviewerAppreciationUploaded?.({
            to: assignment.reviewer.email,
            reviewerName: assignment.reviewer.name,
            paperTitle: assignment.submission.title,
          }))
          .catch(() => {})
      }
      await audit(actor, 'RESEARCH_REVIEWER_CERT_UPLOADED', 'AcademicResearchReviewAssignment', assignment.id, `${assignment.reviewer.name} — ${assignment.submission.title}`)
      return NextResponse.json({ ok: true, assignment: updated })
    }

    return NextResponse.json({ error: 'نوع الرفع غير مدعوم' }, { status: 400 })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin academic-research files POST error:', error)
    return NextResponse.json({ error: 'تعذر رفع الملف' }, { status: 500 })
  }
}
