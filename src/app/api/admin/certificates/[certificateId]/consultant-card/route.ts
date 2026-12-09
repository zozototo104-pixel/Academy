import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { deleteStoredFile } from '@/lib/storage'
import {
  LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES,
  createRegularCertificateUploadUrl,
  isRegularCertificateUploadKey,
  newRegularCertificateUploadKey,
  readLegacyCertificateStoredFile,
  readRegularCertificateDirectUpload,
  sniffLegacyCertificateMime,
  storeConsultantCard,
  type LegacyCertificateMime,
} from '@/lib/legacy-certificate-files'

// رفع كارنيه المستشار بجانب شهادة الاعتماد (رفع فقط، بلا توليد).
// نفس نمط رفع الشهادة: رفع مباشر موقّع للتخزين ثم حفظ، مع بديل
// multipart للملفات الصغيرة. الكارنيه خاص: المعاينة للإدارة فقط.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

type RouteContext = { params: Promise<{ certificateId: string }> }

class ConsultantCardConflict extends Error {}

function cardConflict() {
  return NextResponse.json({
    code: 'CONSULTANT_CARD_CHANGED',
    error: 'تغيّر الكارنيه منذ اختيار الملف. حدّث بيانات الشهادة واختر الملف من جديد.',
  }, { status: 409 })
}

async function loadAccreditationCertificate(certificateId: string) {
  const cert = await db.certificate.findUnique({ where: { id: certificateId } })
  if (!cert || cert.legacy || cert.comprehensiveExamId || cert.type !== 'ACCREDITATION') return null
  return cert
}

function unauthorized(error: any) {
  return error?.message === 'UNAUTHORIZED'
    ? NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    : null
}

// GET — معاينة الكارنيه المرفوع (إدارة فقط، بلا روابط عامة).
export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    await requireAdmin()
    const { certificateId } = await context.params
    const cert = await loadAccreditationCertificate(certificateId)
    if (!cert) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })
    if (!cert.consultantCardFileKey) return NextResponse.json({ error: 'لا يوجد كارنيه مرفوع لهذه الشهادة' }, { status: 404 })
    const stored = await readLegacyCertificateStoredFile(cert.consultantCardFileKey, cert.consultantCardMime)
    if (!stored) return NextResponse.json({ error: 'تعذر قراءة الكارنيه المخزن' }, { status: 404 })
    const mime = sniffLegacyCertificateMime(stored.buffer)
    if (!mime) return NextResponse.json({ error: 'الكارنيه المخزن غير مدعوم' }, { status: 400 })
    // Serve the validated bytes in chunks; buffered function responses can
    // reject a card above 4.5 MB even though uploads support up to 10 MiB.
    let offset = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= stored.buffer.byteLength) {
          controller.close()
          return
        }
        const end = Math.min(offset + 64 * 1024, stored.buffer.byteLength)
        controller.enqueue(new Uint8Array(stored.buffer.subarray(offset, end)))
        offset = end
      },
    })
    return new NextResponse(stream, {
      headers: {
        'Content-Type': mime,
        'Content-Disposition': `inline; filename="consultant-card-${cert.serial}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error: any) {
    const denied = unauthorized(error)
    if (denied) return denied
    console.error('admin consultant card preview error:', error)
    return NextResponse.json({ error: 'تعذر معاينة الكارنيه' }, { status: 500 })
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const admin = await requireAdmin()
    const { certificateId } = await context.params
    const cert = await loadAccreditationCertificate(certificateId)
    if (!cert) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })

    const json = req.headers?.get?.('content-type')?.includes('application/json') || false
    const body: any = json ? await req.json().catch(() => ({})) : null
    if (json && body?.action !== 'PRESIGN' && body?.action !== 'SAVE') {
      return NextResponse.json({ error: 'عملية رفع غير معروفة' }, { status: 400 })
    }
    const form = json ? null : await req.formData()
    const formSnapshot = form?.get('expectedCardFileKey')
    // JSON null and a present empty form field both explicitly mean no card.
    // Missing fields are not the same as an observed empty card slot.
    const expectedCardFileKey: unknown = json ? body?.expectedCardFileKey
      : formSnapshot === '' ? null : formSnapshot ?? undefined
    if ((expectedCardFileKey !== null && typeof expectedCardFileKey !== 'string')
      || expectedCardFileKey !== cert.consultantCardFileKey) return cardConflict()

    if (json && body?.action === 'PRESIGN') {
      const size = Number(body.size)
      const mimeType = String(body.mimeType || '') as LegacyCertificateMime
      if (!Number.isInteger(size) || size <= 0 || size > LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES) {
        return NextResponse.json({ error: 'حجم الملف غير صالح أو يتجاوز 10MB' }, { status: 413 })
      }
      const key = newRegularCertificateUploadKey(cert.id, mimeType)
      const uploadUrl = key && createRegularCertificateUploadUrl(key, cert.id)
      if (!key || !uploadUrl) return NextResponse.json({ error: 'الرفع المباشر غير متاح أو صيغة الملف غير مدعومة' }, { status: 422 })
      return NextResponse.json({ uploadUrl, key, maxBytes: LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES })
    }

    let buffer: Buffer | null = null
    let fileName = 'consultant-card'
    let directKey: string | null = null
    if (json) {
      if (typeof body?.key !== 'string' || !isRegularCertificateUploadKey(body.key, cert.id)) {
        return NextResponse.json({ error: 'مفتاح الملف لا يتبع هذه الشهادة' }, { status: 400 })
      }
      const expectedSize = Number(body.size)
      if (!Number.isInteger(expectedSize) || expectedSize < 1 || expectedSize > LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES) {
        return NextResponse.json({ error: 'حجم الملف غير صالح' }, { status: 400 })
      }
      try {
        buffer = await readRegularCertificateDirectUpload(body.key, cert.id)
      } catch (error: any) {
        if (error?.message === 'STORAGE_FILE_TOO_LARGE') {
          return NextResponse.json({ error: 'الملف المخزّن يتجاوز 10MB' }, { status: 413 })
        }
        throw error
      }
      if (!buffer) return NextResponse.json({ error: 'الملف لم يصل للتخزين' }, { status: 404 })
      if (buffer.byteLength !== expectedSize) {
        return NextResponse.json({ error: 'حجم الملف لا يطابق طلب الرفع' }, { status: 400 })
      }
      const mime = sniffLegacyCertificateMime(buffer)
      const ext = String(body.key).split('.').pop()
      const expectedMime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg'
      if (!mime || mime !== expectedMime) {
        return NextResponse.json({ error: 'نوع الملف لا يطابق محتواه' }, { status: 400 })
      }
      fileName = String(body.fileName || fileName).replace(/[\\/\u0000-\u001f\u007f]/g, '-').slice(0, 200)
      directKey = body.key
    } else {
      const file = form?.get('file')
      if (!(file instanceof File)) return NextResponse.json({ error: 'ارفع ملف الكارنيه أولاً' }, { status: 400 })
      if (file.size <= 0) return NextResponse.json({ error: 'الملف فارغ' }, { status: 400 })
      if (file.size > LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES) {
        return NextResponse.json({ error: 'حجم الملف يتجاوز 10MB' }, { status: 413 })
      }
      buffer = Buffer.from(await file.arrayBuffer())
      fileName = file.name || fileName
    }
    if (!buffer) return NextResponse.json({ error: 'تعذر تجهيز ملف الكارنيه' }, { status: 400 })
    const mime = sniffLegacyCertificateMime(buffer)
    if (!mime) return NextResponse.json({ error: 'الصيغة مرفوضة. ارفع PDF أو JPG أو PNG فقط' }, { status: 400 })

    // Storage is staged separately. The current card and its audit must
    // become visible together, and only one update from the same snapshot
    // may replace the card.
    const stored = await storeConsultantCard(buffer, fileName, mime)
    let readyToCommit = false
    let updated
    try {
      updated = await db.$transaction(async (tx) => {
        const changed = await tx.certificate.updateMany({
          where: {
            id: cert.id,
            legacy: false,
            comprehensiveExamId: null,
            type: 'ACCREDITATION',
            consultantCardFileKey: expectedCardFileKey,
          },
          data: {
            consultantCardFileKey: stored.key,
            consultantCardFileName: fileName,
            consultantCardMime: mime,
            consultantCardUploadedAt: new Date(),
          },
        })
        if (changed.count !== 1) throw new ConsultantCardConflict()

        const next = await tx.certificate.findUniqueOrThrow({ where: { id: cert.id } })
        await tx.auditLog.create({
          data: {
            actorId: admin.id,
            actorName: admin.name || 'Admin',
            action: 'UPLOAD_CONSULTANT_CARD',
            entity: 'Certificate',
            entityId: next.id,
            details: `${next.serial} — ${next.holderName} — ${fileName}`,
          },
        })
        readyToCommit = true
        return next
      })
    } catch (error) {
      // If the callback reached commit but the acknowledgement was lost,
      // keep the staged object rather than delete a potentially active card.
      if (!readyToCommit) await deleteStoredFile(stored.key).catch(() => false)
      if (error instanceof ConsultantCardConflict) {
        return cardConflict()
      }
      throw error
    }
    if (directKey) await deleteStoredFile(directKey).catch(() => false)
    if (cert.consultantCardFileKey && cert.consultantCardFileKey !== stored.key) {
      await deleteStoredFile(cert.consultantCardFileKey).catch(() => false)
    }

    return NextResponse.json({ ok: true, certificate: updated })
  } catch (error: any) {
    const denied = unauthorized(error)
    if (denied) return denied
    console.error('admin consultant card upload error:', error)
    return NextResponse.json({ error: 'تعذر رفع الكارنيه' }, { status: 500 })
  }
}
