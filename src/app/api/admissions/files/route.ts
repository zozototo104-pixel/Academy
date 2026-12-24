import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { deleteStoredFile, storageErrorMessage, storeFileBuffer } from '@/lib/storage'
import { verifyAdmissionUploadToken } from '@/lib/admission-upload-token'
import { extractAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { admissionUploadAllowed, isInitialAdmissionUpload } from '@/lib/admission-upload-recovery'
import { resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'

const MAX_FILE_SIZE = 4 * 1024 * 1024 // 4MB لكل ملف — نرفع كل ملف بطلب مستقل لتجنب 413.
const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/plain', 'text/csv', 'application/csv',
]
const ALLOWED_FILE_RE = /\.(jpe?g|png|webp|heic|heif|pdf|doc|docx|xlsx|xls|txt|csv)$/i

class AdmissionUploadStateChanged extends Error {}

function normalizeDocType(key: string) {
  return key.replace(/^doc_/, '').toUpperCase().slice(0, 40)
}

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData()
    const applicationId = String(form.get('applicationId') || '').trim()
    const reference = String(form.get('reference') || '').trim()
    const uploadToken = String(form.get('uploadToken') || '').trim()
    const docTypeRaw = String(form.get('docType') || '').trim()
    const file = form.get('file') as File | null

    if (!applicationId && !reference) {
      return NextResponse.json({ error: 'معرّف الطلب أو كود التتبع مطلوب قبل رفع المستند' }, { status: 400 })
    }
    if (!file || typeof file !== 'object' || !('arrayBuffer' in file) || !file.size) {
      return NextResponse.json({ error: 'لم يتم اختيار ملف للرفع' }, { status: 400 })
    }

    const app = await db.admissionApplication.findFirst({
      where: applicationId ? { id: applicationId } : { reference },
      select: { id: true, reference: true, email: true, userId: true, status: true, notes: true,
        programRef: { select: { slug: true, category: true, admissionRules: true } },
        files: { select: { docType: true } },
      },
    })
    if (!app) return NextResponse.json({ error: 'لم يتم العثور على طلب الالتحاق' }, { status: 404 })

    const me = await getCurrentUser()
    const tokenAllowed = !me && verifyAdmissionUploadToken(uploadToken, app)
    if (!admissionUploadAllowed(me, app, tokenAllowed)) {
      return NextResponse.json({ error: 'رابط رفع المستندات غير صالح أو انتهت صلاحيته. سجّل الدخول بحساب صاحب الطلب وافتح الطلب نفسه لاستكماله، ولا تنشئ طلبًا جديدًا.' }, { status: 403 })
    }

    const adminUploader = Boolean(me && ['ADMIN', 'STAFF'].includes(me.role))
    const replacementRequest = extractAdmissionDocumentReplacement(app.notes)
    const replacementAllowed = app.status === 'DOCUMENTS_NEED_REPLACEMENT' && !!replacementRequest
    if (!adminUploader && !isInitialAdmissionUpload(app.status) && !replacementAllowed) {
      return NextResponse.json({ error: 'لا يمكن تعديل مستندات هذا الطلب بعد إكمال التقديم. تواصل مع الإدارة إذا طُلب منك استبدال مرفق.' }, { status: 400 })
    }

    const docType = normalizeDocType(docTypeRaw || file.name)
    if (!adminUploader && replacementAllowed && !replacementRequest.docTypes.includes(docType)) {
      // Recovery may also supply an actually missing mandatory document;
      // it may not alter other already saved records or optional types.
      const requirements = resolveProgramAdmissionDocumentRequirements(app.programRef, (app.files || []).map(f => f.docType))
      if (!requirements.missingDocs.some(doc => doc.type === docType)) {
        return NextResponse.json({ error: 'هذا المرفق ليس ضمن المستندات الناقصة أو التي طلبت الإدارة استبدالها.' }, { status: 400 })
      }
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: `حجم ملف «${file.name}» يتجاوز الحد الأقصى 4 ميجابايت — ارفع كل ملف منفصلاً أو اضغط الملف` }, { status: 400 })
    }
    const mime = file.type || 'application/octet-stream'
    if (!ALLOWED_MIME.includes(mime) && !ALLOWED_FILE_RE.test(file.name)) {
      return NextResponse.json({ error: `صيغة ملف «${file.name}» غير مدعومة — المسموح: صور أو PDF أو Word أو Excel أو TXT/CSV` }, { status: 400 })
    }

    const buf = Buffer.from(await file.arrayBuffer())
    const signature = validateAdmissionFileSignature({ buffer: buf, fileName: file.name, mimeType: mime })
    if (!signature.ok) {
      return NextResponse.json({ error: `تم رفض ملف «${file.name}»: ${signature.error}` }, { status: 400 })
    }

    let stored
    try {
      stored = await storeFileBuffer({
        buffer: buf,
        fileName: file.name,
        mimeType: signature.mimeType,
        namespace: `admissions/${app.reference.toLowerCase()}/${docType.toLowerCase()}`,
      })
    } catch (error) {
      return NextResponse.json({ error: storageErrorMessage(error) }, { status: 500 })
    }

    let supersededKeys: string[] = []
    const result = await db.$transaction(async (tx) => {
      // Serialize replacements for one application and recheck its state
      // after the external storage write. Never attach a delayed upload to
      // a request that has already been finalized or reassigned.
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
      const latest = await tx.admissionApplication.findUnique({
        where: { id: app.id }, select: { id: true, userId: true, email: true, status: true, notes: true,
          programRef: { select: { slug: true, category: true, admissionRules: true } },
          files: { select: { docType: true } },
        },
      })
      if (!latest || latest.userId !== app.userId || latest.email !== app.email ||
          latest.status !== app.status || latest.notes !== app.notes) throw new AdmissionUploadStateChanged()
      if (!adminUploader && replacementAllowed && !replacementRequest.docTypes.includes(docType)) {
        const requirements = resolveProgramAdmissionDocumentRequirements(latest.programRef, (latest.files || []).map(f => f.docType))
        if (!requirements.missingDocs.some(doc => doc.type === docType)) throw new AdmissionUploadStateChanged()
      }
      const created = await tx.admissionDocument.create({
        data: {
          admissionId: app.id,
          docType,
          fileName: file.name.slice(0, 180),
          mimeType: stored.mimeType || signature.mimeType,
          size: stored.size || file.size,
          data: null,
          storageProvider: stored.provider,
          storageKey: stored.key,
          fileUrl: stored.url,
        },
        select: { id: true, docType: true, fileName: true, size: true, storageProvider: true },
      })
      // مفاتيح النسخ المستبدلة تُجمع قبل حذف سطورها حتى تُنظّف أجسامها من
      // التخزين بعد تثبيت الجديد — وإلا بقيت وثائق شخصية يتيمة بلا سجل.
      const superseded = await tx.admissionDocument.findMany({
        where: { admissionId: app.id, docType, id: { not: created.id } },
        select: { storageKey: true },
      })
      supersededKeys = superseded.map((row) => row.storageKey).filter((key): key is string => !!key && key !== stored.key)
      await tx.admissionDocument.deleteMany({ where: { admissionId: app.id, docType, id: { not: created.id } } })
      const docs = await tx.admissionDocument.findMany({
        where: { admissionId: app.id },
        select: { docType: true },
        orderBy: { createdAt: 'asc' },
      })
      // Update the legacy summary in the same transaction as the real rows.
      await tx.admissionApplication.update({
        where: { id: app.id },
        data: { documents: JSON.stringify(docs.map(doc => doc.docType)) },
      })
      return { saved: created, documentsCount: docs.length }
    }).catch(async (error) => {
      // Storage succeeded but the database write might have rolled back.
      // Only remove the new object after confirming no committed document
      // references it; an ambiguous commit or unavailable DB is not proof.
      try {
        const linked = await db.admissionDocument.findFirst({ where: { storageKey: stored.key }, select: { id: true } })
        if (!linked) await deleteStoredFile(stored.key).catch(() => false)
      } catch { /* keep the object on an unverifiable commit */ }
      throw error
    })

    // تنظيف جانبي آمن بعد نجاح الاستبدال: فشل الحذف لا يُفشل الرفع أبداً.
    for (const key of supersededKeys) {
      await deleteStoredFile(key).catch(() => false)
    }

    return NextResponse.json({ ok: true, reference: app.reference, document: result.saved, documentsCount: result.documentsCount })
  } catch (e: any) {
    if (e instanceof AdmissionUploadStateChanged) {
      return NextResponse.json({ error: 'تغيرت حالة الطلب أثناء رفع الملف. حدّث حالة الطلب ثم استكمل المستندات الناقصة.', code: 'ADMISSION_UPLOAD_STATE_CHANGED' }, { status: 409 })
    }
    console.error('admissions file upload error:', e)
    return NextResponse.json({ error: 'تعذر رفع المستند، حاول مرة أخرى' }, { status: 500 })
  }
}
