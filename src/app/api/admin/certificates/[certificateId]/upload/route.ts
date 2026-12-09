import { NextRequest, NextResponse } from 'next/server'
import { regularCertificateSnapshot } from '@/lib/regular-certificate-snapshot'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { createSignedStorageUrlForKey, deleteStoredFile } from '@/lib/storage'
import { canUploadCertificateFile } from '@/lib/accreditation-certificate'
import {
  LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES,
  createRegularCertificateUploadUrl,
  isRegularCertificateUploadKey,
  newRegularCertificateUploadKey,
  normalizeQrSize,
  normalizeStampLayout,
  readLegacyCertificateStoredFile,
  readRegularCertificateDirectUpload,
  regularCertificatePreviewKey,
  serializeStampLayout,
  sniffLegacyCertificateMime,
  stampLegacyCertificatePdf,
  storeRegularCertificateOriginal,
  storeRegularCertificatePreview,
  storeRegularCertificateStamped,
  type LegacyCertificateMime,
} from '@/lib/legacy-certificate-files'

function isPreview(value: unknown) {
  return String(value || '').toLowerCase() === 'true'
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300
const INLINE_PREVIEW_MAX_BYTES = 4 * 1024 * 1024

type RouteContext = { params: Promise<{ certificateId: string }> }

function stampedFileName(serial: string) {
  return `${String(serial || 'certificate').replace(/[^a-zA-Z0-9._-]+/g, '-')}-stamped.pdf`
}

// Regular program-completion and accreditation certificates belong to
// this route (upload a ready certificate + stamp QR/serial). Legacy
// graduates and comprehensive exams keep their separate workflows.
async function loadRegularCertificate(certificateId: string) {
  const cert = await db.certificate.findUnique({ where: { id: certificateId } })
  if (!cert || !canUploadCertificateFile(cert)) return null
  return cert
}

async function previewResponse(buffer: Buffer, certificateId: string, adminId: string, filename: string, req: NextRequest, json = false) {
  if (buffer.byteLength <= INLINE_PREVIEW_MAX_BYTES && !json) {
    return new NextResponse(new Uint8Array(buffer), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${filename}"`, 'Cache-Control': 'no-store' },
    })
  }
  // Keep large PDFs off Vercel's function response (default 4.5 MB cap).
  // A fixed per-admin key replaces older previews, instead of leaking an
  // unlimited number of temporary stamped objects.
  const key = regularCertificatePreviewKey(certificateId, adminId)
  await storeRegularCertificatePreview(buffer, key)
  const url = createSignedStorageUrlForKey(key, 300)
  if (!url) throw new Error('PREVIEW_SIGNING_UNAVAILABLE')
  if (json) return NextResponse.json({ ok: true, previewUrl: url }, { headers: { 'Cache-Control': 'no-store' } })
  const redirect = NextResponse.redirect(new URL(url, req.url), 302)
  redirect.headers.set('Cache-Control', 'no-store')
  return redirect
}

// GET — معاينة الختم على الملف الأصلي المخزّن، برابط نظامي (مش blob) حتى
// يعرضها متصفح التلفون داخل إطار النافذة. المواضع توصل كسلسلة layout.
// (مطابق لمسار رفع الخريجين السابقين؛ الفرق الوحيد حارس نوع الشهادة.)
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const admin = await requireAdmin()
    const { certificateId } = await context.params
    const cert = await loadRegularCertificate(certificateId)
    if (!cert) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })
    if (!cert.uploadedFileKey) return NextResponse.json({ error: 'لا يوجد ملف أصلي مخزّن لهذه الشهادة' }, { status: 404 })

    const stored = await readLegacyCertificateStoredFile(cert.uploadedFileKey, cert.uploadedMime)
    if (!stored) return NextResponse.json({ error: 'تعذر قراءة الملف الأصلي المخزن' }, { status: 404 })
    const mime = sniffLegacyCertificateMime(stored.buffer)
    if (!mime) return NextResponse.json({ error: 'الملف الأصلي المخزن غير مدعوم' }, { status: 400 })

    const qrSize = normalizeQrSize(req.nextUrl.searchParams.get('qrSize') || cert.qrSize || 'M')
    const stampLayout = normalizeStampLayout(req.nextUrl.searchParams.get('layout') || cert.qrPosition || 'BOTTOM_LEFT', qrSize)
    const stampedBuffer = await stampLegacyCertificatePdf({
      buffer: stored.buffer,
      mime,
      serial: cert.serial,
      qrToken: cert.qrToken,
      stampLayout,
      qrSize,
      values: {
        holderName: cert.holderName,
        holderNameEn: cert.holderNameEn,
        program: cert.program,
        programEn: cert.programEn,
        grade: cert.grade,
        gradeEn: cert.gradeEn,
        issuedAt: cert.issuedAt,
        serial: cert.serial,
        legacySerial: cert.legacySerial,
      },
    })

    return previewResponse(stampedBuffer, cert.id, admin.id, stampedFileName(cert.serial), req)
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin certificates stamp preview error:', error)
    return NextResponse.json({ error: 'تعذر إنشاء المعاينة' }, { status: 500 })
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const admin = await requireAdmin()
    const { certificateId } = await context.params
    const cert = await loadRegularCertificate(certificateId)
    if (!cert) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })

    const json = req.headers?.get?.('content-type')?.includes('application/json') || false
    const body: any = json ? await req.json().catch(() => ({})) : null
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
    if (json && body?.action !== 'SAVE' && body?.action !== 'PREVIEW') {
      return NextResponse.json({ error: 'عملية رفع غير معروفة' }, { status: 400 })
    }
    const form = json ? null : await req.formData()
    const file = form?.get('file')
    const preview = body?.action === 'PREVIEW' || isPreview(req.nextUrl.searchParams.get('preview')) || isPreview(form?.get('preview'))
    if (!preview) {
      const observed = json ? body?.certificateSnapshot : form?.get('certificateSnapshot')
      if (observed !== regularCertificateSnapshot(cert)) {
        return NextResponse.json({ error: 'تغيّرت الشهادة أو أن النسخة المعروضة قديمة. حدّث الصفحة واختر الملف أو مواضع الختم من جديد.' }, { status: 409 })
      }
    }
    const replacementName = json ? body?.replacementHolderName : form?.get('replacementHolderName')
    const expectedName = json ? body?.expectedHolderName : form?.get('expectedHolderName')
    const hasNameReplacement = replacementName != null
    const newHolderName = typeof replacementName === 'string' ? replacementName.trim() : ''
    if (hasNameReplacement) {
      if (preview || !newHolderName || newHolderName.length > 200) {
        return NextResponse.json({ error: 'أدخل اسم صاحب الشهادة المصحح عند الحفظ (حتى 200 حرف).' }, { status: 400 })
      }
      if (expectedName !== cert.holderName) {
        return NextResponse.json({ error: 'تغيّر اسم صاحب الشهادة. حدّث القائمة وأعد المحاولة.' }, { status: 409 })
      }
      if (!(json && body?.key) && !(file instanceof File)) {
        return NextResponse.json({ error: 'أرفق ملف الشهادة المصحح قبل حفظ الاسم.' }, { status: 409 })
      }
    }
    const qrSize = normalizeQrSize((json ? body?.qrSize : form?.get('qrSize')) || cert.qrSize || 'M')
    const stampLayout = normalizeStampLayout((json ? body?.stampLayout || body?.qrPosition : form?.get('stampLayout') || form?.get('qrPosition')) || cert.qrPosition || 'BOTTOM_LEFT', qrSize)
    const serializedStampLayout = serializeStampLayout(stampLayout)

    let originalBuffer: Buffer | null = null
    let originalFileName = cert.uploadedFileName || stampedFileName(cert.serial)
    let originalMime = sniffLegacyCertificateMime(Buffer.alloc(0))
    let hasNewFile = false
    let directKey: string | null = null

    if (json && body?.key) {
      if (!isRegularCertificateUploadKey(body.key, cert.id)) return NextResponse.json({ error: 'مفتاح الملف لا يتبع هذه الشهادة' }, { status: 400 })
      const expectedSize = Number(body.size)
      if (!Number.isInteger(expectedSize) || expectedSize < 1 || expectedSize > LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES) {
        return NextResponse.json({ error: 'حجم الملف غير صالح' }, { status: 400 })
      }
      let buffer: Buffer | null
      try {
        buffer = await readRegularCertificateDirectUpload(body.key, cert.id)
      } catch (error: any) {
        if (error?.message === 'STORAGE_FILE_TOO_LARGE') return NextResponse.json({ error: 'الملف المخزّن يتجاوز 10MB' }, { status: 413 })
        throw error
      }
      if (!buffer) return NextResponse.json({ error: 'الملف لم يصل للتخزين' }, { status: 404 })
      if (buffer.byteLength !== expectedSize) return NextResponse.json({ error: 'حجم الملف لا يطابق طلب الرفع' }, { status: 400 })
      originalBuffer = buffer
      originalMime = sniffLegacyCertificateMime(buffer)
      const ext = body.key.split('.').pop()
      const expectedMime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg'
      if (!originalMime || originalMime !== expectedMime) return NextResponse.json({ error: 'نوع الملف لا يطابق محتواه' }, { status: 400 })
      originalFileName = String(body.fileName || originalFileName).replace(/[\\/\u0000-\u001f\u007f]/g, '-').slice(0, 200)
      hasNewFile = true
      directKey = body.key
    } else if (file instanceof File) {
      if (file.size <= 0) return NextResponse.json({ error: 'الملف فارغ' }, { status: 400 })
      if (file.size > LEGACY_CERTIFICATE_UPLOAD_MAX_BYTES) return NextResponse.json({ error: 'حجم الملف يتجاوز 10MB' }, { status: 413 })
      originalBuffer = Buffer.from(await file.arrayBuffer())
      originalFileName = file.name || originalFileName
      originalMime = sniffLegacyCertificateMime(originalBuffer)
      hasNewFile = true
      if (!originalMime) return NextResponse.json({ error: 'الصيغة مرفوضة. ارفع PDF أو JPG أو PNG فقط' }, { status: 400 })
    } else if (cert.uploadedFileKey) {
      const stored = await readLegacyCertificateStoredFile(cert.uploadedFileKey, cert.uploadedMime)
      if (!stored) return NextResponse.json({ error: 'تعذر قراءة الملف الأصلي المخزن' }, { status: 404 })
      originalBuffer = stored.buffer
      originalMime = sniffLegacyCertificateMime(stored.buffer)
      if (!originalMime) return NextResponse.json({ error: 'الملف الأصلي المخزن غير مدعوم' }, { status: 400 })
    } else {
      return NextResponse.json({ error: 'ارفع ملف شهادة أولاً' }, { status: 400 })
    }

    if (!originalBuffer || !originalMime) {
      return NextResponse.json({ error: 'تعذر تجهيز الملف الأصلي للختم' }, { status: 400 })
    }

    const stampedBuffer = await stampLegacyCertificatePdf({
      buffer: originalBuffer,
      mime: originalMime,
      serial: cert.serial,
      qrToken: cert.qrToken,
      stampLayout,
      qrSize,
      values: {
        holderName: hasNameReplacement ? newHolderName : cert.holderName,
        holderNameEn: cert.holderNameEn,
        program: cert.program,
        programEn: cert.programEn,
        grade: cert.grade,
        gradeEn: cert.gradeEn,
        issuedAt: cert.issuedAt,
        serial: cert.serial,
        legacySerial: cert.legacySerial,
      },
    })

    if (preview) return previewResponse(stampedBuffer, cert.id, admin.id, stampedFileName(cert.serial), req, json)

    let originalStored: Awaited<ReturnType<typeof storeRegularCertificateOriginal>> | null = null
    let stampedStored: Awaited<ReturnType<typeof storeRegularCertificateStamped>> | null = null
    let updated
    let transactionPrepared = false
    try {
      originalStored = hasNewFile ? await storeRegularCertificateOriginal(originalBuffer, originalFileName, originalMime) : null
      stampedStored = await storeRegularCertificateStamped(stampedBuffer, stampedFileName(cert.serial))
      const update = {
        where: {
          id: cert.id,
          holderName: cert.holderName,
          qrPosition: cert.qrPosition,
          qrSize: cert.qrSize,
          valid: cert.valid,
          revokedAt: cert.revokedAt,
          uploadedFileKey: cert.uploadedFileKey,
          stampedFileKey: cert.stampedFileKey,
        },
        data: {
          ...(originalStored ? {
            uploadedFileKey: originalStored.key,
            uploadedFileName: originalFileName,
            uploadedMime: originalMime,
          } : {}),
          ...(hasNameReplacement ? { holderName: newHolderName } : {}),
          stampedFileKey: stampedStored.key,
          qrPosition: serializedStampLayout,
          qrSize: 'CUSTOM',
        },
      }
      updated = await db.$transaction(async (tx) => {
        const row = await tx.certificate.update(update)
        await tx.auditLog.create({
          data: {
            actorId: admin.id,
            actorName: admin.name || 'Admin',
            action: hasNameReplacement ? 'UPDATE_CERTIFICATE_HOLDER_NAME'
              : hasNewFile ? 'UPLOAD_REGULAR_CERTIFICATE_FILE' : 'RESTAMP_REGULAR_CERTIFICATE_FILE',
            entity: 'Certificate',
            entityId: cert.id,
            details: hasNameReplacement
              ? JSON.stringify({ serial: cert.serial, from: cert.holderName, to: newHolderName, replacement: true })
              : `${cert.serial} — ${cert.holderName} — custom-stamp-layout`,
          },
        })
        // Once the callback returns, COMMIT may have succeeded even if its
        // acknowledgement is lost. Never delete potentially referenced bytes.
        transactionPrepared = true
        return row
      })
    } catch (error) {
      if (!transactionPrepared) {
        if (originalStored) await deleteStoredFile(originalStored.key).catch(() => false)
        if (stampedStored) await deleteStoredFile(stampedStored.key).catch(() => false)
      }
      if ((error as { code?: string })?.code === 'P2025') {
        return NextResponse.json({ error: 'تغيّرت الشهادة أثناء الحفظ. حدّث القائمة وأعد المحاولة.' }, { status: 409 })
      }
      throw error
    }
    // The finalized originals are stored under their own private keys;
    // temporary browser uploads and stamp previews are no longer needed.
    if (directKey) await deleteStoredFile(directKey).catch(() => false)
    await deleteStoredFile(regularCertificatePreviewKey(cert.id, admin.id)).catch(() => false)

    return NextResponse.json({ ok: true, certificate: updated, stampedFileKey: stampedStored.key })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin certificates upload error:', error)
    return NextResponse.json({ error: 'تعذر رفع وختم الشهادة' }, { status: 500 })
  }
}
