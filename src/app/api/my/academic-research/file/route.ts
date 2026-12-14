import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { readStoredFile } from '@/lib/storage'
import { readLegacyCertificateStoredFile } from '@/lib/legacy-certificate-files'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const safeAscii = fileName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'document'
  return `${disposition}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
}

// GET /api/my/academic-research/file?kind=CERT|ID_CARD|SUBMISSION|COMMITTEE_PROOF|PUB_CERT&id=...
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })

    const kind = String(req.nextUrl.searchParams.get('kind') || '').toUpperCase()
    const id = String(req.nextUrl.searchParams.get('id') || '').trim()
    const inline = req.nextUrl.searchParams.get('inline') === '1'

    const profile = await db.academicResearcherProfile.findUnique({
      where: { userId: user.id },
      include: { certificate: true },
    })
    if (!profile || profile.status === 'DELETED') {
      return NextResponse.json({ error: 'ملف الباحث الأكاديمي غير متاح' }, { status: 404 })
    }

    let stored: { buffer: Buffer; mimeType: string } | null = null
    let fileName = 'document'
    let mimeType = 'application/octet-stream'

    if (kind === 'CERT') {
      const cert = profile.certificate
      if (!cert?.stampedFileKey) return NextResponse.json({ error: 'لم ترفع الإدارة شهادة الاعتماد بعد' }, { status: 404 })
      stored = await readLegacyCertificateStoredFile(cert.stampedFileKey, 'application/pdf')
      fileName = `${cert.serial}-researcher-certificate.pdf`
      mimeType = 'application/pdf'
    } else if (kind === 'ID_CARD') {
      if (!profile.idCardFileKey) return NextResponse.json({ error: 'لم ترفع الإدارة كارنيه الباحث بعد' }, { status: 404 })
      stored = await readStoredFile({ provider: profile.idCardProvider || 'local', key: profile.idCardFileKey, mimeType: profile.idCardMime })
      fileName = profile.idCardFileName || 'researcher-id-card'
      mimeType = profile.idCardMime || 'application/octet-stream'
    } else if (kind === 'SUBMISSION' || kind === 'COMMITTEE_PROOF' || kind === 'PUB_CERT') {
      if (!id) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      const sub = await db.academicResearchSubmission.findUnique({ where: { id } })
      if (!sub || sub.userId !== user.id || sub.status === 'DELETED') {
        return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      }
      if (kind === 'SUBMISSION') {
        stored = await readStoredFile({ provider: sub.storageProvider, key: sub.fileKey, mimeType: sub.mimeType })
        fileName = sub.fileName
        mimeType = sub.mimeType
      } else if (kind === 'COMMITTEE_PROOF') {
        if (!sub.committeeProofFileKey) return NextResponse.json({ error: 'ملف اللجنة غير متوفر' }, { status: 404 })
        stored = await readStoredFile({ provider: sub.committeeProofProvider || 'local', key: sub.committeeProofFileKey, mimeType: sub.committeeProofMime })
        fileName = sub.committeeProofFileName || 'committee-proof'
        mimeType = sub.committeeProofMime || 'application/octet-stream'
      } else {
        if (!sub.pubCertFileKey) return NextResponse.json({ error: 'شهادة البحث غير متوفرة بعد' }, { status: 404 })
        stored = await readStoredFile({ provider: sub.pubCertProvider || 'local', key: sub.pubCertFileKey, mimeType: sub.pubCertMime })
        fileName = sub.pubCertFileName || 'research-certificate.pdf'
        mimeType = sub.pubCertMime || 'application/pdf'
      }
    } else {
      return NextResponse.json({ error: 'نوع الملف غير معروف' }, { status: 400 })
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
  } catch (error) {
    console.error('my academic-research file GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل الملف' }, { status: 500 })
  }
}
