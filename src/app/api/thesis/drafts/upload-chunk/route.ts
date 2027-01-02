import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { storeFileBuffer, deleteStoredFile } from '@/lib/storage'
import { enqueueOutbox } from '@/lib/outbox'
import { draftScope, draftStageOpen, draftTransaction, draftView, sameDraftGeneration, draftChunkSize, maxDraftSize, DraftError } from '@/lib/thesis-drafts'

export const runtime = 'nodejs'
export const maxDuration = 60
const string = (v: FormDataEntryValue | null) => typeof v === 'string' ? v.trim() : ''
function integer(v: FormDataEntryValue | null) {
  const text = string(v)
  return /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : -1
}

export async function POST(req: NextRequest) {
  let storedKey = ''
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') throw new DraftError('رفع المسودة متاح لصاحب البحث فقط', 403)
    const limited = enforceApiRateLimit(req, 'thesis-draft-upload', 60, 600_000, actor.id)
    if (limited) return limited
    const contentLength = Number(req.headers.get('content-length') || 0)
    if (contentLength > draftChunkSize + 32768) throw new DraftError('حجم جزء الملف غير صالح', 413)
    const form = await req.formData()
    const thesisId = string(form.get('thesisId'))
    const uploadId = string(form.get('uploadId'))
    const planVersion = integer(form.get('planVersion'))
    const titleRevision = integer(form.get('titleRevision'))
    const total = integer(form.get('total'))
    const index = integer(form.get('index'))
    const complete = form.get('complete') === '1'
    const cancel = form.get('cancel') === '1'
    if (!thesisId || thesisId.length > 120 || !/^[a-zA-Z0-9_-]{8,120}$/.test(uploadId) || planVersion < 0 || titleRevision < 0 ||
        total < 1 || total > Math.ceil(maxDraftSize / draftChunkSize)) throw new DraftError('بيانات رفع المسودة غير صالحة', 400)
    const generation = { planVersion, titleRevision }
    const where = { thesisId, uploadId }
    const fileName = string(form.get('fileName')).replace(/[\r\n]/g, ' ')
    const studentNote = string(form.get('studentNote'))
    if (!cancel && (!fileName || fileName.length > 220 || !/\.(pdf|docx)$/i.test(fileName) || studentNote.length > 3000)) throw new DraftError('يسمح بملفات PDF أو DOCX فقط وملاحظة حتى 3000 حرف', 400)
    const part = form.get('chunk')
    let bytes: Buffer | null = null
    if (!complete && !cancel) {
      if (!(part instanceof File) || part.size <= 0 || part.size > draftChunkSize || index < 0 || index >= total) throw new DraftError('جزء الملف غير صالح', 400)
      bytes = Buffer.from(await part.arrayBuffer())
    }
    const prepared = await draftTransaction(async tx => {
      const scope = await draftScope(tx, actor, thesisId, true)
      if (cancel) {
        await tx.thesisDraftChunk.deleteMany({ where: { ...where, ...generation } })
        return { cancelled: true } as const
      }
      // Idempotent completion after lost response, even if academic status
      // has subsequently changed; never create a second submitted draft.
      const existing = await tx.thesisDraft.findUnique({ where: { thesisId_uploadId: where } })
      if (existing) {
        if (!sameDraftGeneration(existing, generation)) throw new DraftError('معرف الرفع مرتبط بمراجعة أخرى', 409)
        return { draft: existing } as const
      }
      if (!sameDraftGeneration(generation, scope.thesis) || !(await draftStageOpen(tx, scope, true))) throw new DraftError('تغيّرت الخطة أو أُغلق رفع المسودات؛ حدّث الصفحة', 409)
      await tx.thesisDraftChunk.deleteMany({ where: { thesisId, OR: [
        { createdAt: { lt: new Date(Date.now() - 86400000) } },
        { planVersion: { not: planVersion } }, { titleRevision: { not: titleRevision } },
      ] } })
      if (!complete && bytes) {
        const active = await tx.thesisDraftChunk.findMany({ where: { thesisId }, distinct: ['uploadId'], select: { uploadId: true }, take: 4 })
        if (active.length >= 3 && !active.some(row => row.uploadId === uploadId)) throw new DraftError('توجد عمليات رفع غير مكتملة؛ ألغِ الرفع السابق أو أعد المحاولة لاحقًا', 409)
        const parts = await tx.thesisDraftChunk.findMany({ where, select: { index: true, total: true, data: true, planVersion: true, titleRevision: true } })
        if (parts.some(row => row.total !== total || !sameDraftGeneration(row, generation))) throw new DraftError('أجزاء المسودة لا تطابق الرفع الحالي', 409)
        if (parts.filter(row => row.index !== index).reduce((sum, row) => sum + Buffer.from(row.data, 'base64').length, 0) + bytes.length > maxDraftSize) throw new DraftError('الحد الأقصى للملف 20MB', 413)
        await tx.thesisDraftChunk.upsert({
          where: { thesisId_uploadId_index: { ...where, index } },
          create: { ...where, ...generation, index, total, data: bytes.toString('base64') },
          update: { data: bytes.toString('base64') },
        })
        return { index } as const
      }
      const rows = await tx.thesisDraftChunk.findMany({ where, orderBy: { index: 'asc' } })
      if (rows.length !== total || rows.some((row, i) => row.index !== i || row.total !== total || !sameDraftGeneration(row, generation))) throw new DraftError('لم تكتمل أجزاء المسودة', 400)
      const buffer = Buffer.concat(rows.map(row => Buffer.from(row.data, 'base64')))
      if (!buffer.length || buffer.length > maxDraftSize) throw new DraftError('حجم المسودة غير صالح', 413)
      const pdf = /\.pdf$/i.test(fileName) && buffer.subarray(0, 4).toString() === '%PDF'
      const docx = /\.docx$/i.test(fileName) && buffer.subarray(0, 2).toString() === 'PK'
      if (!pdf && !docx) throw new DraftError('محتوى الملف لا يطابق PDF أو DOCX', 400)
      return { buffer, mimeType: pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        chunks: rows.map(row => ({ id: row.id, updatedAt: row.updatedAt.getTime() })) } as const
    })
    if ('draft' in prepared && prepared.draft) return NextResponse.json({ ok: true, draft: draftView(prepared.draft) })
    if ('cancelled' in prepared) return NextResponse.json({ ok: true, cancelled: true })
    if ('index' in prepared) return NextResponse.json({ ok: true, index: prepared.index })
    if (!('buffer' in prepared) || !prepared.buffer || !prepared.mimeType || !prepared.chunks) throw new Error('DRAFT_PREPARATION_FAILED')
    const buffer = prepared.buffer, mimeType = prepared.mimeType, fingerprint = prepared.chunks
    const stored = await storeFileBuffer({ buffer, fileName, mimeType, namespace: 'thesis' })
    storedKey = stored.key
    const saved = await draftTransaction(async tx => {
      const scope = await draftScope(tx, actor, thesisId, true)
      const existing = await tx.thesisDraft.findUnique({ where: { thesisId_uploadId: where } })
      if (existing) {
        if (!sameDraftGeneration(existing, generation)) throw new DraftError('معرف الرفع مرتبط بمراجعة أخرى', 409)
        return existing
      }
      if (!sameDraftGeneration(generation, scope.thesis) || !(await draftStageOpen(tx, scope, true))) throw new DraftError('تغيّرت الخطة أثناء رفع المسودة', 409)
      const rows = await tx.thesisDraftChunk.findMany({ where, orderBy: { index: 'asc' }, select: { id: true, updatedAt: true } })
      if (rows.length !== fingerprint.length || rows.some((row, i) => row.id !== fingerprint[i].id || row.updatedAt.getTime() !== fingerprint[i].updatedAt)) throw new DraftError('تغيّرت أجزاء الرفع؛ ابدأ رفعًا جديدًا', 409)
      const previous = await tx.thesisDraft.findFirst({ where: { thesisId }, orderBy: { version: 'desc' }, select: { version: true } })
      const draft = await tx.thesisDraft.create({ data: { ...where, ...generation, version: (previous?.version || 0) + 1,
        title: scope.thesis.title, storageKey: stored.key, fileName, mimeType, size: buffer.length, studentNote: studentNote || null,
      } })
      await tx.thesisDraftChunk.deleteMany({ where })
      const studentPrefix = actor.name ? `رفع الطالب ${actor.name} ` : ''
      const notice = { kind: 'THESIS', title: 'مسودة بحث جديدة للمراجعة', body: `${studentPrefix}مسودة #${draft.version} لبحث «${draft.title}»؛ لا تُعدّ تسليمًا نهائيًا.` }
      if (!(await enqueueOutbox(tx, { ...notice, key: 'thesis-draft:' + draft.id + ':admins', recipientRole: 'ADMINS', link: '/admin?tab=thesis' }))) throw new Error('DRAFT_NOTICE_NOT_SAVED')
      if (scope.admission.supervisorId && !(await enqueueOutbox(tx, { ...notice, key: 'thesis-draft:' + draft.id + ':supervisor', recipientUserId: scope.admission.supervisorId, link: '/supervisor' }))) throw new Error('DRAFT_NOTICE_NOT_SAVED')
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role, action: 'SUBMIT_THESIS_DRAFT',
        entity: 'ThesisDraft', entityId: draft.id, details: 'Draft ' + draft.version + ', plan ' + planVersion } })
      return draft
    })
    if (saved.storageKey !== stored.key) await deleteStoredFile(stored.key).catch(() => false)
    storedKey = ''
    return NextResponse.json({ ok: true, draft: draftView(saved) })
  } catch (err) {
    // After an uncertain commit, delete only when the database confirms no
    // draft references the freshly generated private storage key.
    if (storedKey) {
      const referenced = await db.thesisDraft.findFirst({ where: { storageKey: storedKey }, select: { id: true } }).catch(() => undefined)
      if (referenced === null) await deleteStoredFile(storedKey).catch(() => false)
    }
    if (err instanceof DraftError) return NextResponse.json({ error: err.message }, { status: err.status })
    if (err instanceof Error && err.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    console.error('thesis draft upload failed')
    return NextResponse.json({ error: 'تعذر رفع المسودة' }, { status: 500 })
  }
}
