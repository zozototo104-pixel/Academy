import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { emailCertificateIssued } from '@/lib/mailer'
import { adminPaginationMeta, cleanAdminQuery, parseAdminPagination } from '@/lib/admin-query'
import { completeEnrollmentIfEligible } from '@/lib/enrollment-completion'

import { createHash } from 'node:crypto'
import { certificateNoticeCallback, certificateNoticeKey, certificateNoticeReceiptKey, createCertificateNoticeLedger, dispatchCertificateNotice, isDefinitiveWhatsAppRejection, noticeCanSend, noticeView, reconcileCertificateNoticeReceipt, type NoticeChannel, type NoticeOutcome, type NoticeView } from '@/lib/certificate-identity'
import { certificateVerificationUrl } from '@/lib/w3c/certificate-credential'
import { certificateRestorationBlockReason } from '@/lib/certificate-identity'
import { accreditationHolderName } from '@/lib/accreditation-certificate'
import { nextCertSerial } from '@/lib/settings'
import { randomBytes } from 'node:crypto'

type CertificateNoticeSource = 'regular' | 'comprehensive' | 'legacy'
type CertificateNoticeSelection = { source: CertificateNoticeSource; examId?: string; candidateId?: string }
class CertificateNoticeError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const certificateNoticeTemplate = process.env.CERTIFICATE_NOTICE_WHATSAPP_TEMPLATE?.trim() || 'certificate_ready_ar'
const certificateNoticeLedger = createCertificateNoticeLedger(db)

// The signed webhook writes the current claim directly. Reconcile an
// opaque-message receipt as a fallback for Meta events without callback data.
async function readCertificateWhatsAppNotice(id: string) {
  return reconcileCertificateNoticeReceipt(certificateNoticeLedger, id, async messageId => {
    const [receipt, archived] = await Promise.all([
      certificateNoticeLedger.read(certificateNoticeReceiptKey(messageId)),
      db.whatsAppConversationMessage.findFirst({ where: { whatsappMessageId: messageId, direction: 'OUTBOUND' }, select: { status: true } }),
    ])
    if (archived?.status === 'READ' || archived?.status === 'DELIVERED') return archived.status
    return receipt || archived?.status || null
  })
}

function certificateNoticeSelection(req: NextRequest): CertificateNoticeSelection {
  const source = req.nextUrl.searchParams.get('source')
  if (source !== 'regular' && source !== 'comprehensive' && source !== 'legacy') {
    throw new CertificateNoticeError(400, 'مصدر بطاقة الشهادة غير صالح')
  }
  const examId = req.nextUrl.searchParams.get('examId') || undefined
  const candidateId = req.nextUrl.searchParams.get('candidateId') || undefined
  if (source === 'comprehensive' && (!examId || !candidateId)) {
    throw new CertificateNoticeError(400, 'معرّف الامتحان والمرشح مطلوبان')
  }
  return { source, examId, candidateId }
}

async function loadCertificateNotice(id: string, selection: CertificateNoticeSelection) {
  const { normalizePhone, normalizePhoneToInternationalWaId, SUPPORTED_COUNTRIES } = await import('@/lib/admission-validation')
  const { hasAactTestRecipient } = await import('@/lib/prod-safety')
  const cert = await db.certificate.findUnique({
    where: { id },
    select: {
      id: true, type: true, legacy: true, comprehensiveExamId: true, serial: true, qrToken: true,
      holderName: true, valid: true, revokedAt: true, uploadedFileKey: true, stampedFileKey: true, country: true,
      user: { select: { id: true, role: true, email: true, notificationEmail: true, phone: true, country: true } },
    },
  })
  if (!cert) throw new CertificateNoticeError(404, 'الشهادة غير موجودة')
  const matches = selection.source === 'regular'
    ? cert.type === 'PROGRAM_COMPLETION' && !cert.legacy && !cert.comprehensiveExamId
    : selection.source === 'legacy'
      ? cert.type === 'PROGRAM_COMPLETION' && cert.legacy && !cert.comprehensiveExamId
      : cert.type === 'COMPREHENSIVE_EXAM' && !cert.legacy && cert.comprehensiveExamId === selection.examId
  if (!matches) throw new CertificateNoticeError(404, 'الشهادة لا تتبع البطاقة المحددة')
  const name = cert.holderName.replace(/\s+/g, ' ').trim()
  if (!cert.valid || cert.revokedAt || !cert.uploadedFileKey || !cert.stampedFileKey || !cert.qrToken || !cert.serial || !name) {
    throw new CertificateNoticeError(409, 'الإشعار متاح فقط لشهادة صالحة رُفعت وحُفظت مختومة')
  }
  const owner = cert.user
  if (!owner || owner.role !== 'STUDENT') throw new CertificateNoticeError(409, 'الشهادة غير مرتبطة بحساب طالب صالح للإشعار')
  if (selection.source === 'comprehensive') {
    const candidate = await db.comprehensiveExamCandidate.findFirst({
      where: { id: selection.candidateId, examId: selection.examId, userId: owner.id,
        attempts: { some: { status: 'GRADED', passed: true, examId: selection.examId } } },
      select: { id: true },
    })
    if (!candidate) throw new CertificateNoticeError(409, 'شهادة الامتحان لا تطابق المرشح الناجح المرتبط بها')
  }
  if (hasAactTestRecipient(owner.email)) throw new CertificateNoticeError(409, 'لا يرسل إشعار الشهادة إلى حساب تجريبي')
  // The very same helper encodes the QR in stampLegacyCertificatePdf.
  const url = certificateVerificationUrl(cert)
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new CertificateNoticeError(409, 'رابط الشهادة الرسمي غير مهيأ عبر HTTPS')
  }
  const address = String(owner.notificationEmail || owner.email || '').trim()
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) && !hasAactTestRecipient(address) ? address : null
  const normalized = normalizePhone(owner.phone || '')
  const country = owner.country || cert.country
  const knownCountry = Boolean(country && country !== 'أخرى' && SUPPORTED_COUNTRIES.includes(country))
  const digits = normalized.startsWith('+') || knownCountry ? normalizePhoneToInternationalWaId(normalized, country) : ''
  const phone = /^[1-9]\d{7,14}$/.test(digits) ? digits : null
  const parameters: [string, string, string] = [name, cert.serial, url]
  const revision = createHash('sha256').update(JSON.stringify([
    cert.id, cert.stampedFileKey, cert.uploadedFileKey, parameters, owner.id, owner.email, email, phone, selection,
  ])).digest('hex')
  return { cert, parameters, email, phone, revision }
}
type CertificateNoticeContext = Awaited<ReturnType<typeof loadCertificateNotice>>

function certificateNoticeResponse(ctx: CertificateNoticeContext, email: NoticeView, whatsapp: NoticeView) {
  return NextResponse.json({
    certificateId: ctx.cert.id, holderName: ctx.cert.holderName, serial: ctx.cert.serial,
    revision: ctx.revision, emailAddress: ctx.email, whatsappNumber: ctx.phone ? '+' + ctx.phone : null,
    email, whatsapp,
  }, { headers: { 'Cache-Control': 'no-store' } })
}

function certificateNoticeReadiness(view: NoticeView, reason: string | null): NoticeView {
  return reason && noticeCanSend(view) ? { status: 'BLOCKED', message: reason } : view
}

async function certificateNoticeStatus(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('certificateId') || ''
  if (!id) throw new CertificateNoticeError(400, 'معرّف الشهادة مطلوب')
  const ctx = await loadCertificateNotice(id, certificateNoticeSelection(req))
  const { isEmailDeliveryConfigured } = await import('@/lib/mailer')
  const { getWhatsAppCloudConfig } = await import('@/lib/whatsapp-cloud')
  const [emailState, whatsappState, emailConfigured] = await Promise.all([
    certificateNoticeLedger.read(certificateNoticeKey(id, 'email')),
    readCertificateWhatsAppNotice(id),
    isEmailDeliveryConfigured(),
  ])
  return certificateNoticeResponse(ctx,
    certificateNoticeReadiness(noticeView(emailState), !ctx.email ? 'لا يوجد بريد صالح للطالب' : !emailConfigured ? 'خدمة البريد غير مهيأة' : null),
    certificateNoticeReadiness(noticeView(whatsappState), !ctx.phone ? 'لا يوجد رقم واتساب دولي صالح للطالب' : !getWhatsAppCloudConfig() ? 'خدمة واتساب غير مهيأة' : null),
  )
}

async function certificateNoticeSend(req: NextRequest, body: { certificateId?: unknown; revision?: unknown; confirmed?: unknown; whatsappConsent?: unknown }, admin: { id: string; name?: string | null }) {
  if (!req.headers.get('content-type')?.includes('application/json')) {
    throw new CertificateNoticeError(415, 'طلب JSON مطلوب')
  }
  if (body.confirmed !== true || typeof body.certificateId !== 'string' || !body.certificateId ||
      typeof body.revision !== 'string' || !/^[a-f0-9]{64}$/.test(body.revision)) {
    throw new CertificateNoticeError(400, 'يجب تأكيد بيانات الإشعار أولًا')
  }
  const { checkDatabaseRateLimit, rateLimitJson } = await import('@/lib/rate-limit')
  const limit = await checkDatabaseRateLimit('certificate-notify:admin:' + admin.id, 60, 60_000)
  if (!limit.ok) return rateLimitJson(limit)
  const ctx = await loadCertificateNotice(body.certificateId, certificateNoticeSelection(req))
  if (ctx.revision !== body.revision) {
    throw new CertificateNoticeError(409, 'تغيّرت بيانات الشهادة أو الطالب؛ أعد فتح الإشعار للتأكيد')
  }
  const { emailTemplate, infoRows, isEmailDeliveryConfigured, sendCertificateNoticeEmail } = await import('@/lib/mailer')
  const { checkOfficialWhatsAppTemplate, getWhatsAppCloudConfig, sendOfficialWhatsAppTemplate, WhatsAppTemplateRequestError } = await import('@/lib/whatsapp-cloud')
  const config = getWhatsAppCloudConfig()
  const [name, serial, url] = ctx.parameters
  const text = [
    'عزيزي/عزيزتي ' + name + '،',
    'مبارك لكم التخرج، تم توثيق وتصديق شهادتكم لدى الأكاديمية الأمريكية للاستشارات والتدريب (AACT).',
    'الرقم التسلسلي للشهادة: ' + serial,
    'رابط التحقق من الشهادة: ' + url,
    'يمكنكم التحقق من صحة الشهادة بإدخال الرقم التسلسلي في صفحة التحقق من الشهادات، أو مسح رمز QR المثبت على شهادتكم.',
    'نتمنى لكم دوام التوفيق والنجاح.',
  ].join('\n\n')
  const safeName = name.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c])
  const run = async (channel: NoticeChannel, prepare: () => Promise<string | null>, send: (claimId: string) => Promise<NoticeOutcome>) => {
    try {
      if (channel === 'whatsapp') await readCertificateWhatsAppNotice(ctx.cert.id)
      return await dispatchCertificateNotice(certificateNoticeLedger, certificateNoticeKey(ctx.cert.id, channel), prepare, send)
    }
    catch {
      return { view: { status: 'UNKNOWN', message: 'تعذر التحقق من سجل الإرسال؛ راجع السجل قبل إعادة الإرسال.' } as NoticeView, newlySent: false, providerMessageId: undefined }
    }
  }
  const [emailResult, whatsappResult] = await Promise.all([
    run('email', async () => {
      if (!ctx.email) return 'لا يوجد بريد صالح للطالب'
      return await isEmailDeliveryConfigured() ? null : 'خدمة البريد غير مهيأة'
    }, async () => {
      const delivery = await sendCertificateNoticeEmail({
        to: ctx.email!, identityMail: true, event: 'CERTIFICATE_VERIFIED',
        subject: 'توثيق وتصديق الشهادة — الأكاديمية الأمريكية للاستشارات والتدريب', text,
        html: emailTemplate('توثيق وتصديق الشهادة',
          '<p>عزيزي/عزيزتي <strong>' + safeName + '</strong>،</p><p>مبارك لكم التخرج، تم توثيق وتصديق شهادتكم لدى الأكاديمية الأمريكية للاستشارات والتدريب (AACT).</p>' +
          infoRows([{ label: 'الرقم التسلسلي للشهادة', value: serial }, { label: 'رابط التحقق', value: url }]) +
          '<p>يمكنكم التحقق من صحة الشهادة بإدخال الرقم التسلسلي في صفحة التحقق من الشهادات، أو مسح رمز QR المثبت على شهادتكم.</p><p>نتمنى لكم دوام التوفيق والنجاح.</p>',
          { label: 'التحقق من الشهادة', url }),
      })
      if (delivery === 'SENT') return { status: 'SENT' }
      if (delivery === 'RETRYABLE') return { status: 'RETRYABLE', message: 'لم يقبل مزود البريد الرسالة؛ تحقق من إعدادات البريد وعنوان الطالب ثم أعد المحاولة.' }
      return { status: 'UNKNOWN', message: 'تعذر تأكيد إرسال البريد؛ راجع سجل البريد قبل إعادة الإرسال.' }
    }),
    run('whatsapp', async () => {
      if (body.whatsappConsent !== true) return 'يجب تأكيد موافقة الطالب على تلقي إشعارات واتساب'
      if (!ctx.phone) return 'لا يوجد رقم واتساب دولي صالح للطالب'
      if (!config) return 'خدمة واتساب غير مهيأة'
      const row = await db.setting.findUnique({ where: { key: 'COMPREHENSIVE_EXAM_WHATSAPP_WABA_ID' }, select: { value: true } })
      const wabaId = String(row?.value || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim()
      if (wabaId) {
        const check = await checkOfficialWhatsAppTemplate(certificateNoticeTemplate, 'ar', wabaId, { bodyParameterCount: 3 })
        if (check.checked && !check.ok) return check.message
        if (check.checked && check.headerFormat === 'IMAGE') return 'قالب الشهادة يجب أن يستخدم رأسًا نصيًا ثابتًا دون صورة'
      }
      return null
    }, async (claimId) => {
      try {
        const result = await sendOfficialWhatsAppTemplate(ctx.phone!, certificateNoticeTemplate, ctx.parameters, {
          languageCode: 'ar', callbackData: certificateNoticeCallback(ctx.cert.id, claimId),
        })
        const providerMessageId = String(result?.messages?.[0]?.id || '').trim()
        if (!providerMessageId) return { status: 'UNKNOWN', message: 'لم تُرجع Meta معرّف رسالة؛ راجع سجل المزوّد قبل إعادة الإرسال.' }
        return { status: 'SENT', providerMessageId }
      } catch (error) {
        if (error instanceof WhatsAppTemplateRequestError &&
            isDefinitiveWhatsAppRejection(error.httpStatus, error.errorCode, error.hasMessageId)) {
          return { status: 'RETRYABLE', message: 'رفضت Meta طلب الإرسال (رمز ' + String(error.errorCode) + '). صحّح السبب ثم أعد المحاولة.' }
        }
        return { status: 'UNKNOWN', message: 'تعذر تأكيد إرسال واتساب؛ راجع سجل Meta قبل أي إعادة إرسال.' }
      }
    }),
  ])
  if (whatsappResult.newlySent && ctx.phone) {
    const { recordWhatsAppOutboundMessage } = await import('@/lib/whatsapp-conversations')
    await recordWhatsAppOutboundMessage({
      waId: ctx.phone, phoneNumberId: config?.phoneNumberId || null, displayName: name,
      text: 'قالب إشعار الشهادة — الرقم التسلسلي: ' + serial,
      sender: 'SYSTEM', whatsappMessageId: whatsappResult.providerMessageId || null,
      sentById: admin.id, sentByName: admin.name || 'Admin', rawType: 'template',
      meta: { certificateNoticeId: ctx.cert.id, templateName: certificateNoticeTemplate },
    }).catch(() => { console.warn('Certificate notice WhatsApp archive failed') })
  }
  // Read after the archive write too, closing the early-webhook race.
  let whatsappView = whatsappResult.view
  try {
    const raw = await readCertificateWhatsAppNotice(ctx.cert.id)
    // Retain a request-local BLOCKED reason if no durable claim was made.
    const durable = noticeView(raw)
    if (!noticeCanSend(durable) || whatsappView.status !== 'BLOCKED') whatsappView = durable
  } catch { /* preserve the already-known per-request result */ }
  await db.auditLog.create({ data: {
    actorId: admin.id, actorName: admin.name || 'Admin', action: 'NOTIFY_CERTIFICATE_STUDENT',
    entity: 'Certificate', entityId: ctx.cert.id,
    details: serial + ' — email=' + emailResult.view.status + '; whatsapp=' + whatsappView.status + '; whatsappConsent=' + (body.whatsappConsent === true),
  } }).catch(() => { console.warn('Certificate notice audit failed') })
  return certificateNoticeResponse(ctx, emailResult.view, whatsappView)
}

function certificateNoticeErrorResponse(error: unknown) {
  if (error instanceof CertificateNoticeError) return NextResponse.json({ error: error.message }, { status: error.status })
  console.error('Certificate notification request failed')
  return NextResponse.json({ error: 'تعذر إتمام طلب الإشعار؛ افتح حالة الإشعار قبل إعادة المحاولة' }, { status: 500 })
}

function cleanOptional(value: unknown) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ')
  return text || null
}

function cleanEnglishName(value: unknown) {
  const text = cleanOptional(value)
  if (!text) return null
  if (!/^[A-Za-z .'-]+$/.test(text)) throw new Error('INVALID_ENGLISH_NAME')
  return text
}

// GET /api/admin/certificates — كل الشهادات الصادرة
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const sp = req.nextUrl.searchParams
    if (sp.get('action') === 'notify-student') {
      try { return await certificateNoticeStatus(req) }
      catch (error) { return certificateNoticeErrorResponse(error) }
    }
    const { page, pageSize, skip, take } = parseAdminPagination(sp, { pageSize: 25, maxPageSize: 100 })
    const search = cleanAdminQuery(sp.get('search'))
    const type = cleanAdminQuery(sp.get('type'))
    const status = cleanAdminQuery(sp.get('status'))
    const where: any = {
      ...(type && type !== 'ALL' ? { type } : {}),
      ...(status === 'VALID' ? { valid: true } : status === 'REVOKED' ? { valid: false } : {}),
      ...(search
        ? {
            OR: [
              { serial: { contains: search, mode: 'insensitive' } },
              { qrToken: { contains: search, mode: 'insensitive' } },
              { holderName: { contains: search, mode: 'insensitive' } },
              { program: { contains: search, mode: 'insensitive' } },
              { grade: { contains: search, mode: 'insensitive' } },
              { country: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    }
    const [certificates, total] = await Promise.all([
      db.certificate.findMany({
        where,
        orderBy: { issuedAt: 'desc' },
        skip,
        take,
      }),
      db.certificate.count({ where }),
    ])
    return NextResponse.json({ certificates: certificates.map(cert => ({ ...cert, restoreBlockedReason: certificateRestorationBlockReason(cert) })), total, pagination: adminPaginationMeta(page, pageSize, total) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin certificates GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الشهادات' }, { status: 500 })
  }
}

// PATCH /api/admin/certificates — إلغاء شهادة بسبب إلزامي
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => ({}))
    const { id, reason } = body
    const certId = String(id || '').trim()
    const revocationReason = String(reason || '').trim().slice(0, 1000)
    if (!certId) return NextResponse.json({ error: 'معرّف الشهادة مطلوب' }, { status: 400 })

    const cert = await db.certificate.findUnique({ where: { id: certId } })
    if (!cert) return NextResponse.json({ error: 'الشهادة غير موجودة' }, { status: 404 })

    if (body.action === 'update') {
      // تحديث الحقول المرسلة فقط — تعديل الاسم العربي لا يمسح الحقول
      // الإنجليزية، والعكس صحيح.
      const data: Record<string, string | null> = {}
      let holderNameChange: { from: string; to: string } | null = null
      if ('holderName' in body) {
        const holderName = cleanOptional(body.holderName)
        if (!holderName || holderName.length > 200) {
          return NextResponse.json({ error: 'اسم صاحب الشهادة مطلوب (حتى 200 حرف)' }, { status: 400 })
        }
        data.holderName = holderName
        if (holderName !== cert.holderName) holderNameChange = { from: cert.holderName, to: holderName }
      }
      if ('holderNameEn' in body) data.holderNameEn = cleanEnglishName(body.holderNameEn)
      if ('programEn' in body) data.programEn = cleanOptional(body.programEn)
      if ('gradeEn' in body) data.gradeEn = cleanOptional(body.gradeEn)
      if (!Object.keys(data).length) {
        return NextResponse.json({ error: 'لا توجد حقول للتحديث' }, { status: 400 })
      }
      const updated = await db.certificate.update({ where: { id: certId }, data })
      if (holderNameChange) {
        await audit(admin, 'UPDATE_CERTIFICATE_HOLDER_NAME', 'Certificate', certId,
          JSON.stringify({ serial: cert.serial, from: holderNameChange.from, to: holderNameChange.to }))
      }
      if ('holderNameEn' in data || 'programEn' in data || 'gradeEn' in data) {
        await audit(admin, 'UPDATE_CERTIFICATE_ENGLISH_FIELDS', 'Certificate', certId, `${cert.serial} — ${updated.holderName}`)
      }
      return NextResponse.json({ ok: true, certificate: updated })
    }

    if (body.action === 'restore') {
      if (revocationReason.length < 6) return NextResponse.json({ error: 'سبب إعادة اعتماد الشهادة إلزامي (6 أحرف على الأقل)' }, { status: 400 })
      const blocked = certificateRestorationBlockReason(cert)
      if (blocked) return NextResponse.json({ error: blocked }, { status: 409 })

      return await db.$transaction(async (tx) => {
        const conflict = (error: string) => NextResponse.json({ error }, { status: 409 })
        if (!cert.legacy && cert.type === 'PROGRAM_COMPLETION') {
          const enrollment = cert.enrollmentId
            ? await tx.enrollment.findUnique({ where: { id: cert.enrollmentId } })
            : await tx.enrollment.findFirst({ where: { certificateNo: cert.serial, ...(cert.userId ? { userId: cert.userId } : {}) } })
          if (!enrollment || enrollment.status !== 'COMPLETED' || enrollment.certificateNo !== cert.serial ||
              (cert.userId && enrollment.userId !== cert.userId)) {
            return conflict('تعذر إثبات ارتباط الشهادة بسجل التخرج الأصلي المكتمل')
          }
          // An absent original admission must never fall back to a newer
          // application (and its possibly unrelated financial scholarship).
          if (!cert.admissionId) return conflict('تعذر تحديد طلب الالتحاق الأصلي للشهادة؛ يلزم التحقق الإداري من الربط قبل إعادة الاعتماد')
          const admission = await tx.admissionApplication.findUnique({ where: { id: cert.admissionId } })
          if (!admission || admission.userId !== enrollment.userId || admission.programId !== enrollment.programId ||
              admission.status !== 'CERTIFIED') {
            return conflict('طلب الالتحاق الأصلي لا يطابق سجل التخرج المعتمد')
          }
          const { evaluateProgramCertificateEligibility } = await import('@/lib/certificate-eligibility')
          const eligibility = await evaluateProgramCertificateEligibility({
            userId: enrollment.userId, programId: enrollment.programId, admissionId: cert.admissionId, client: tx, strictAdmissionPayments: true,
          })
          if (!eligibility.ok) return conflict(eligibility.error || 'الشهادة لا تستوفي شروط الاعتماد الأكاديمية والمالية')
        } else if (cert.type === 'COMPREHENSIVE_EXAM') {
          if (!cert.comprehensiveExamId || !cert.userId) return conflict('تعذر ربط الشهادة بالامتحان والطالب')
          const exam = await tx.comprehensiveExam.findUnique({ where: { id: cert.comprehensiveExamId }, select: { specializationProgramId: true } })
          if (!exam || !exam.specializationProgramId || exam.specializationProgramId !== cert.certificateScope) {
            return conflict('تخصص الشهادة لا يطابق الامتحان الشامل الأصلي')
          }
          const passed = await tx.comprehensiveExamAttempt.findFirst({
            where: { examId: cert.comprehensiveExamId, status: 'GRADED', passed: true,
              candidate: { examId: cert.comprehensiveExamId, userId: cert.userId, status: 'APPROVED' } },
            select: { id: true },
          })
          if (!passed) {
            // Historical qualification allowed a null candidate.userId and
            // looked up an existing student by email. Reconstruct only the
            // exact original issuance, using its immutable audit entry,
            // account/enrollment, exam, specialty, name, grade and date.
            // A matching email or a newer successful attempt alone is never enough.
            const user = await tx.user.findUnique({ where: { id: cert.userId }, select: { id: true, email: true, role: true } })
            const enrollment = cert.enrollmentId ? await tx.enrollment.findUnique({ where: { id: cert.enrollmentId }, select: { userId: true, programId: true, status: true } }) : null
            const originalExam = await tx.comprehensiveExam.findUnique({ where: { id: cert.comprehensiveExamId }, select: { programId: true } })
            if (!user || user.role !== 'STUDENT' || !enrollment || enrollment.userId !== user.id ||
                enrollment.status !== 'COMPLETED' || enrollment.programId !== originalExam?.programId) {
              return conflict('تعذر إثبات هوية صاحب الشهادة التاريخية')
            }
            const candidates = await tx.comprehensiveExamAttempt.findMany({
              where: {
                examId: cert.comprehensiveExamId, status: 'GRADED', passed: true,
                submittedAt: { lte: cert.issuedAt },
                candidate: { examId: cert.comprehensiveExamId, userId: null, status: 'APPROVED',
                  email: { equals: user.email.trim().toLowerCase(), mode: 'insensitive' }, fullName: cert.holderName,
                  createdAt: { lte: cert.issuedAt } },
              },
              select: { id: true, score: true, candidate: { select: { id: true, email: true } } },
            })
            const matching = candidates.filter(a => a.score !== null && cert.grade === `${a.score}%`)
            const issuance = await tx.auditLog.findMany({
              where: { action: 'QUALIFY_COMPREHENSIVE_EXAM', entity: 'Certificate', entityId: cert.id },
              select: { details: true },
            })
            if (matching.length !== 1 || issuance.length !== 1 ||
                issuance[0].details !== `${cert.serial} — ${cert.holderName} — ${matching[0].candidate.email.trim().toLowerCase()} — امتحان شامل ${matching[0].score}% — التخصص: ${cert.program}`) {
              return conflict('تعذر إثبات المرشح والمحاولة الأصليين من سجل إصدار الشهادة؛ راجع الربط التاريخي يدوياً')
            }
            // Do not backfill a candidate identity from mutable contact
            // data. The historical certificate alone is restored below.
          }
        }

        const changed = await tx.certificate.updateMany({
          where: { id: cert.id, valid: cert.valid, revokedAt: cert.revokedAt,
            revokedById: cert.revokedById, revokedReason: cert.revokedReason },
          data: { valid: true, revokedAt: null, revokedReason: null, revokedById: null },
        })
        if (changed.count !== 1) return conflict('تغيرت حالة الشهادة؛ حدّث الصفحة وأعد المحاولة')
        await tx.auditLog.create({ data: {
          actorId: admin.id, actorName: admin.name || 'Admin', action: 'RESTORE_CERTIFICATE',
          entity: 'Certificate', entityId: cert.id,
          details: JSON.stringify({ serial: cert.serial, restoreReason: revocationReason,
            previousRevocation: { at: cert.revokedAt, reason: cert.revokedReason, actorId: cert.revokedById } }),
        } })
        const certificate = await tx.certificate.findUniqueOrThrow({ where: { id: cert.id } })
        return NextResponse.json({ ok: true, certificate })
      }, { isolationLevel: 'Serializable', timeout: 20000 })
    }

    if (!revocationReason) return NextResponse.json({ error: 'سبب إلغاء الشهادة إلزامي' }, { status: 400 })
    if (!cert.valid) return NextResponse.json({ error: 'الشهادة ملغاة مسبقاً' }, { status: 409 })

    const revokedAt = new Date()
    const updated = await db.certificate.update({
      where: { id: certId },
      data: { valid: false, revokedAt, revokedReason: revocationReason, revokedById: admin.id },
    })

    await audit(admin, 'REVOKE_CERTIFICATE', 'Certificate', certId, `${cert.serial} — ${cert.holderName} — ${revocationReason}`)
    return NextResponse.json({ ok: true, certificate: updated })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    if (e?.message === 'INVALID_ENGLISH_NAME') {
      return NextResponse.json({ error: "الاسم بالإنجليزي يجب أن يحتوي على حروف لاتينية ومسافات و . - ' فقط" }, { status: 400 })
    }
    console.error('admin certificates PATCH error:', e)
    return NextResponse.json({ error: 'تعذر إلغاء الشهادة' }, { status: 500 })
  }
}

// POST /api/admin/certificates — إصدار شهادة برنامج من مسار الإكمال المركزي فقط
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    if (body?.action === 'notify-student') {
      try { return await certificateNoticeSend(req, body, admin) }
      catch (error) { return certificateNoticeErrorResponse(error) }
    }
    if (body?.action === 'issue-accreditation') {
      // إصدار يدوي لشهادة اعتماد لطلب معتمد بلا شهادة صالحة. الحارس:
      // طلب اعتماد معتمد + رسوم فئة مسوّاة (مسددة أو معفاة بصفر) أو
      // بلا فاتورة فئة أصلاً (فئة صفرية) + لا شهادة صالحة قائمة.
      const agentId = String(body.agentId || '').trim()
      if (!agentId) return NextResponse.json({ error: 'معرّف طلب الاعتماد مطلوب' }, { status: 400 })
      const ACC_LABEL: Record<string, string> = {
        COMPANY: 'اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)',
        CONSULTANT: 'اعتماد مستشار دولي',
        TRAINER: 'اعتماد مدرب دولي معتمد',
        QUALITY: 'اعتماد الجودة',
      }
      const issued = await db.$transaction(async (tx: any) => {
        await tx.$queryRaw`SELECT id FROM "AgentApplication" WHERE id = ${agentId} FOR UPDATE`
        const agent = await tx.agentApplication.findUnique({ where: { id: agentId }, include: { certificates: true } })
        if (!agent) return { error: 'طلب الاعتماد غير موجود', status: 404 }
        if (agent.kind !== 'ACCREDITATION' || agent.status !== 'APPROVED') {
          return { error: 'الإصدار اليدوي لطلبات الاعتماد المعتمدة فقط', status: 409 }
        }
        if ((agent.certificates || []).some((c: any) => c.type === 'ACCREDITATION' && c.valid && !c.revokedAt)) {
          return { error: 'توجد شهادة اعتماد صالحة لهذا الطلب أصلاً', status: 409 }
        }
        const categoryPayments = await tx.payment.findMany({
          where: { agentId, purpose: 'ACCREDITATION' },
          select: { status: true, amount: true, amountCents: true },
        })
        const settled = categoryPayments.some((pay: any) =>
          pay.status === 'PAID' ||
          (pay.status === 'WAIVED' && (pay.amountCents === 0 || pay.amount === 0)))
        if (categoryPayments.length && !settled) {
          return { error: 'رسوم فئة الاعتماد غير مسوّاة بعد — لا إصدار قبل السداد أو الإعفاء', status: 409 }
        }
        const serial = await nextCertSerial()
        const certificate = await tx.certificate.create({
          data: {
            serial,
            qrToken: randomBytes(16).toString('hex'),
            type: 'ACCREDITATION',
            holderName: accreditationHolderName(agent),
            program: ACC_LABEL[agent.accreditationType || ''] || 'اعتماد دولي',
            country: agent.country,
            agentId: agent.id,
          },
        })
        return { certificate }
      })
      if ((issued as any).error) {
        return NextResponse.json({ error: (issued as any).error }, { status: (issued as any).status })
      }
      const certificate = (issued as any).certificate
      await audit(admin, 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL', 'Certificate', certificate.id,
        `${certificate.serial} — ${certificate.holderName} (${certificate.program}) — agent=${agentId}`)
      return NextResponse.json({ ok: true, certificate })
    }

    const { admissionId, holderName, program, country, userId, enrollmentId } = body

    const app = admissionId
      ? await db.admissionApplication.findUnique({ where: { id: admissionId } })
      : null
    if (admissionId && !app) {
      return NextResponse.json({ error: 'طلب الالتحاق المرتبط بالشهادة غير موجود' }, { status: 404 })
    }

    const resolvedHolderName = (app?.fullName || holderName || '').trim()
    const resolvedProgramTitle = (app?.program || program || '').trim()
    const resolvedUserId = app?.userId || userId || null
    const resolvedProgram = app?.programId
      ? { id: app.programId }
      : resolvedProgramTitle
        ? await db.program.findFirst({
            where: { OR: [{ titleAr: resolvedProgramTitle }, { titleAr: { contains: resolvedProgramTitle, mode: 'insensitive' } }, { titleEn: { contains: resolvedProgramTitle, mode: 'insensitive' } }] },
            select: { id: true },
          })
        : null

    const result = await completeEnrollmentIfEligible({
      enrollmentId: enrollmentId || null,
      userId: resolvedUserId,
      programId: resolvedProgram?.id || null,
      admissionId: app?.id || null,
      holderName: resolvedHolderName,
      programTitle: resolvedProgramTitle,
      country: app?.country || country || null,
      requireEligible: true,
    })

    if (!result.ok || !result.certificate) {
      return NextResponse.json(
        { error: result.error || 'لا يمكن إصدار الشهادة قبل اكتمال التسجيل والدفع وشروط النجاح.', eligibility: result.eligibility, missing: result.missing, code: result.code },
        { status: result.httpStatus || 422 }
      )
    }

    const cert = result.certificate
    const linkedUser = await db.user.findUnique({ where: { id: cert.userId }, select: { email: true, name: true } })
    await notify(cert.userId, 'CERTIFICATE', 'تم إصدار شهادتك', `أُصدرت شهادتك لبرنامج «${cert.program}» برقم ${cert.serial} — متاحة في بوابة الطالب.`, 'dashboard')
    const email = app?.email || linkedUser?.email
    if (email && result.certificateIssued) await emailCertificateIssued(email, linkedUser?.name || cert.holderName, cert.program, cert.serial)

    await audit(
      admin,
      result.certificateIssued ? 'ISSUE_CERTIFICATE' : 'COMPLETE_ENROLLMENT_EXISTING_CERTIFICATE',
      'Certificate',
      cert.id,
      `${cert.serial} — ${cert.holderName} (${cert.program}) — enrollment=${result.enrollmentId || 'unknown'}`
    )
    return NextResponse.json({ ok: true, certificate: cert, eligibility: result.eligibility, completed: result.completed })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin certificates POST error:', e)
    return NextResponse.json({ error: 'تعذر إصدار الشهادة' }, { status: 500 })
  }
}
