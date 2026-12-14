import { createHash, randomBytes } from 'crypto'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { audit, notify } from '@/lib/notify'
import { createCertificateQrToken, nextCertificateSerial } from '@/lib/certificate-identity'
import { buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'

export const ACADEMIC_RESEARCHER_SLUG = 'academic-researcher-accreditation'
export const DEFAULT_RESEARCHER_ACCREDITATION_FEE_USD = 150
export const DEFAULT_PEER_REVIEW_FEE_USD = 100
export const DEFAULT_RESEARCHER_VALIDITY_MONTHS = 12
export const MAX_RESEARCH_FILE_BYTES = 25 * 1024 * 1024 // 25 MB
export const MAX_ID_CARD_FILE_BYTES = 15 * 1024 * 1024 // 15 MB

type DbClient = typeof db | Prisma.TransactionClient

const BLOCKED_EXTENSIONS = new Set([
  'exe', 'dll', 'msi', 'bat', 'cmd', 'sh', 'bash', 'ps1', 'vbs', 'jar',
  'html', 'htm', 'xhtml', 'svg', 'svgz', 'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx',
  'php', 'phtml', 'asp', 'aspx', 'jsp', 'cgi', 'pl', 'py', 'rb', 'scr', 'com',
])

const ALLOWED_RESEARCH_EXTENSIONS: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  zip: 'application/zip',
}

const ALLOWED_CARD_EXTENSIONS: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

export function extractFileExtension(fileName: string): string {
  const base = String(fileName || '').trim().split(/[\\/]/).pop() || ''
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return ''
  return base.slice(idx + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function sanitizeDisplayFileName(fileName: string, fallback = 'research-file'): string {
  const raw = String(fileName || '').trim().split(/[\\/]/).pop() || ''
  const clean = raw.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 160)
  return clean || fallback
}

function startsWithBytes(buf: Buffer, sig: number[]): boolean {
  if (buf.length < sig.length) return false
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) return false
  }
  return true
}

function looksLikeDangerousMarkup(buf: Buffer): boolean {
  const head = buf.subarray(0, 512).toString('utf8').trimStart().toLowerCase()
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script') || head.startsWith('<svg')
}

export function validateAcademicResearchFile(
  fileName: string,
  mimeType: string | null | undefined,
  buffer: Buffer,
  maxBytes = MAX_RESEARCH_FILE_BYTES,
): { ok: true; ext: string; mimeType: string; safeName: string } | { ok: false; error: string } {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return { ok: false, error: 'الملف فارغ أو غير صالح' }
  }
  if (buffer.byteLength > maxBytes) {
    return { ok: false, error: `حجم الملف يتجاوز الحد المسموح (${Math.round(maxBytes / (1024 * 1024))} ميجابايت)` }
  }
  const safeName = sanitizeDisplayFileName(fileName)
  const ext = extractFileExtension(safeName)
  const lowerMime = String(mimeType || '').toLowerCase().split(';')[0].trim()

  if (!ext || BLOCKED_EXTENSIONS.has(ext) || lowerMime.includes('html') || lowerMime.includes('javascript') || lowerMime.includes('svg')) {
    return { ok: false, error: 'نوع الملف غير مسموح لأسباب أمنية. الصيغ المدعومة: PDF, DOC, DOCX, RTF, ODT, PPTX, XLSX, TXT, ZIP.' }
  }
  if (!ALLOWED_RESEARCH_EXTENSIONS[ext]) {
    return { ok: false, error: 'صيغة الملف غير مدعومة. الصيغ المدعومة: PDF, DOC, DOCX, RTF, ODT, PPT, PPTX, XLS, XLSX, TXT, ZIP.' }
  }

  // Magic-byte verification for common structured formats & executable blocking (MZ / ELF / Mach-O)
  if (startsWithBytes(buffer, [0x4d, 0x5a]) || startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46])) {
    return { ok: false, error: 'الملفات التنفيذية غير مسموحة' }
  }
  if (ext === 'pdf' && !startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46])) {
    return { ok: false, error: 'الملف لا يطابق صيغة PDF صالحة' }
  }
  if (['docx', 'pptx', 'xlsx', 'odt', 'zip'].includes(ext) && !startsWithBytes(buffer, [0x50, 0x4b])) {
    return { ok: false, error: `محتوى الملف لا يطابق صيغة ${ext.toUpperCase()} صالحة` }
  }
  if (ext === 'rtf' && !buffer.subarray(0, 12).toString('ascii').startsWith('{\\rtf')) {
    return { ok: false, error: 'الملف لا يطابق صيغة RTF صالحة' }
  }
  if (ext === 'txt' && looksLikeDangerousMarkup(buffer)) {
    return { ok: false, error: 'محتوى الملف النصي يحتوي وسوماً غير مسموحة' }
  }

  return { ok: true, ext, mimeType: ALLOWED_RESEARCH_EXTENSIONS[ext], safeName }
}

export function validateIdCardFile(
  fileName: string,
  mimeType: string | null | undefined,
  buffer: Buffer,
): { ok: true; ext: string; mimeType: string; safeName: string } | { ok: false; error: string } {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return { ok: false, error: 'الملف فارغ أو غير صالح' }
  }
  if (buffer.byteLength > MAX_ID_CARD_FILE_BYTES) {
    return { ok: false, error: 'حجم ملف الكارنيه يتجاوز الحد المسموح (15 ميجابايت)' }
  }
  const safeName = sanitizeDisplayFileName(fileName, 'researcher-card')
  const ext = extractFileExtension(safeName)
  if (!ext || !ALLOWED_CARD_EXTENSIONS[ext]) {
    return { ok: false, error: 'صيغة الكارنيه المدعومة هي PDF أو PNG أو JPG أو WEBP فقط' }
  }
  if (ext === 'pdf' && !startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46])) {
    return { ok: false, error: 'ملف PDF غير صالح' }
  }
  if (ext === 'png' && !startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47])) {
    return { ok: false, error: 'ملف PNG غير صالح' }
  }
  if ((ext === 'jpg' || ext === 'jpeg') && !startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
    return { ok: false, error: 'ملف JPG غير صالح' }
  }
  if (ext === 'webp' && !(buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP')) {
    return { ok: false, error: 'ملف WEBP غير صالح' }
  }
  return { ok: true, ext, mimeType: ALLOWED_CARD_EXTENSIONS[ext], safeName }
}

export function hashReviewToken(rawToken: string): string {
  return createHash('sha256').update(String(rawToken || '').trim()).digest('hex')
}

export function generateReviewToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(24).toString('base64url')
  return { rawToken, tokenHash: hashReviewToken(rawToken) }
}

export function addMonthsSafe(base: Date, months: number): Date {
  const next = new Date(base.getTime())
  next.setMonth(next.getMonth() + Math.max(1, Math.round(months)))
  return next
}

export function effectiveResearcherStatus(
  profile: { status: string; expiresAt: Date | string; revokedAt?: Date | string | null; deletedAt?: Date | string | null },
  now = new Date(),
): 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'DELETED' {
  if (profile.status === 'DELETED' || profile.deletedAt) return 'DELETED'
  if (profile.status === 'REVOKED' || profile.revokedAt) return 'REVOKED'
  const expiresAt = profile.expiresAt instanceof Date ? profile.expiresAt : new Date(profile.expiresAt)
  if (profile.status === 'EXPIRED' || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) {
    return 'EXPIRED'
  }
  return 'ACTIVE'
}

export function isResearcherAccreditationActive(
  profile: { status: string; expiresAt: Date | string; revokedAt?: Date | string | null; deletedAt?: Date | string | null } | null | undefined,
  now = new Date(),
): boolean {
  if (!profile) return false
  return effectiveResearcherStatus(profile, now) === 'ACTIVE'
}

export async function ensureAcademicResearcherProgram(client: DbClient = db) {
  const existing = await client.program.findUnique({ where: { slug: ACADEMIC_RESEARCHER_SLUG } })
  if (existing) return existing

  const flow = getServiceFlow(ACADEMIC_RESEARCHER_SLUG)
  const defaultRules = {
    ...(buildServiceAdmissionDefaults(flow) || {}),
    peerReviewFeeUsd: DEFAULT_PEER_REVIEW_FEE_USD,
    annualValidityMonths: DEFAULT_RESEARCHER_VALIDITY_MONTHS,
  }

  return client.program.create({
    data: {
      slug: ACADEMIC_RESEARCHER_SLUG,
      titleAr: flow?.title || 'برنامج اعتماد الباحث الأكاديمي والبحوث المحكّمة',
      titleEn: 'Academic Researcher Accreditation & Peer Review Program',
      description: flow?.summary || 'اعتماد سنوي للباحثين الأكاديميين مع شهادة وكارنيه وزاوية بحثية عامة ونشر وتحكيم البحوث العلمية.',
      category: 'SERVICE',
      hours: 1,
      price: DEFAULT_RESEARCHER_ACCREDITATION_FEE_USD,
      icon: 'book-open-check',
      features: JSON.stringify(flow?.highlights || []),
      active: true,
      order: 67,
      credentialType: 'SERVICE',
      admissionRules: JSON.parse(JSON.stringify(defaultRules)),
    },
  })
}

export async function getAcademicResearchRules(client: DbClient = db) {
  const program = await ensureAcademicResearcherProgram(client)
  const raw = program.admissionRules && typeof program.admissionRules === 'object' && !Array.isArray(program.admissionRules)
    ? (program.admissionRules as Record<string, unknown>)
    : {}
  const peerReviewFeeRaw = Number(raw.peerReviewFeeUsd)
  const peerReviewFeeUsd = Number.isFinite(peerReviewFeeRaw) && peerReviewFeeRaw >= 0
    ? Math.round(peerReviewFeeRaw * 100) / 100
    : DEFAULT_PEER_REVIEW_FEE_USD
  const validityRaw = Number(raw.annualValidityMonths)
  const annualValidityMonths = Number.isFinite(validityRaw) && validityRaw >= 1 && validityRaw <= 60
    ? Math.round(validityRaw)
    : DEFAULT_RESEARCHER_VALIDITY_MONTHS
  const accreditationFeeUsd = program.price != null && Number.isFinite(Number(program.price)) && Number(program.price) >= 0
    ? Math.round(Number(program.price) * 100) / 100
    : DEFAULT_RESEARCHER_ACCREDITATION_FEE_USD

  return {
    program,
    accreditationFeeUsd,
    peerReviewFeeUsd,
    peerReviewFeeCents: Math.round(peerReviewFeeUsd * 100),
    annualValidityMonths,
  }
}

export async function generateUniqueResearcherSlug(client: DbClient, fullName: string, fullNameEn?: string | null): Promise<string> {
  const baseRaw = String(fullNameEn || fullName || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const base = baseRaw || 'researcher'
  let candidate = `${base}-${randomBytes(3).toString('hex')}`
  for (let i = 0; i < 8; i++) {
    const exists = await client.academicResearcherProfile.findUnique({ where: { slug: candidate }, select: { id: true } })
    if (!exists) return candidate
    candidate = `${base}-${randomBytes(4).toString('hex')}`
  }
  return `researcher-${Date.now().toString(36)}`
}

export async function isAcademicResearcherAdmission(
  client: DbClient,
  admission: { programId?: string | null; program?: string | null },
): Promise<boolean> {
  if (admission.programId) {
    const prog = await client.program.findUnique({ where: { id: admission.programId }, select: { slug: true } })
    if (prog?.slug === ACADEMIC_RESEARCHER_SLUG) return true
  }
  return String(admission.program || '').includes('الباحث الأكاديمي')
}

export async function activateAcademicResearcherFromAdmission(
  client: typeof db,
  admissionId: string,
  actor?: { id?: string | null; name: string } | null,
) {
  const app = await client.admissionApplication.findUnique({
    where: { id: admissionId },
    include: { programRef: { select: { id: true, slug: true, titleAr: true, titleEn: true } } },
  })
  if (!app) return null
  const isResearcher = app.programRef?.slug === ACADEMIC_RESEARCHER_SLUG || String(app.program || '').includes('الباحث الأكاديمي')
  if (!isResearcher) return null

  let userId = app.userId
  if (!userId && app.email) {
    const matched = await client.user.findUnique({ where: { email: app.email.trim().toLowerCase() }, select: { id: true } }).catch(() => null)
    if (matched) {
      userId = matched.id
      await client.admissionApplication.update({ where: { id: app.id }, data: { userId } }).catch(() => null)
    }
  }
  if (!userId) return null

  const rules = await getAcademicResearchRules(client)
  const now = new Date()

  const result = await client.$transaction(async (tx) => {
    const existing = await tx.academicResearcherProfile.findUnique({
      where: { userId },
      include: { certificate: true },
    })

    if (existing) {
      // Idempotent if already activated for this exact admission and active
      if (existing.admissionId === app.id && existing.status === 'ACTIVE' && existing.expiresAt > now) {
        return { profile: existing, certificate: existing.certificate, newlyActivated: false }
      }
      const nextExpiry = addMonthsSafe(existing.expiresAt > now ? existing.expiresAt : now, rules.annualValidityMonths)
      let cert = existing.certificate
      if (!cert) {
        const serial = await nextCertificateSerial(tx)
        cert = await tx.certificate.create({
          data: {
            serial,
            qrToken: createCertificateQrToken(),
            type: 'ACADEMIC_RESEARCHER',
            holderName: app.fullName,
            holderNameEn: app.fullNameEn || null,
            program: app.programRef?.titleAr || app.program,
            programEn: app.programRef?.titleEn || 'Academic Researcher Accreditation',
            country: app.country,
            userId,
            admissionId: app.id,
            valid: true,
          },
        })
      } else if (!cert.valid) {
        cert = await tx.certificate.update({
          where: { id: cert.id },
          data: { valid: true, revokedAt: null, revokedReason: null, revokedById: null },
        })
      }

      const updated = await tx.academicResearcherProfile.update({
        where: { id: existing.id },
        data: {
          admissionId: app.id,
          fullName: app.fullName,
          fullNameEn: app.fullNameEn || existing.fullNameEn,
          country: app.country || existing.country,
          status: 'ACTIVE',
          accreditedAt: now,
          expiresAt: nextExpiry,
          revokedAt: null,
          revokedReason: null,
          revokedById: null,
          deletedAt: null,
          deletedReason: null,
          deletedById: null,
          certificateId: cert.id,
        },
      })
      if (app.status !== 'CERTIFIED') {
        await tx.admissionApplication.update({ where: { id: app.id }, data: { status: 'CERTIFIED' } })
      }
      return { profile: updated, certificate: cert, newlyActivated: true }
    }

    const slug = await generateUniqueResearcherSlug(tx, app.fullName, app.fullNameEn)
    const serial = await nextCertificateSerial(tx)
    const cert = await tx.certificate.create({
      data: {
        serial,
        qrToken: createCertificateQrToken(),
        type: 'ACADEMIC_RESEARCHER',
        holderName: app.fullName,
        holderNameEn: app.fullNameEn || null,
        program: app.programRef?.titleAr || app.program,
        programEn: app.programRef?.titleEn || 'Academic Researcher Accreditation',
        country: app.country,
        userId,
        admissionId: app.id,
        valid: true,
      },
    })
    const expiresAt = addMonthsSafe(now, rules.annualValidityMonths)
    const created = await tx.academicResearcherProfile.create({
      data: {
        userId,
        admissionId: app.id,
        slug,
        fullName: app.fullName,
        fullNameEn: app.fullNameEn || null,
        country: app.country,
        status: 'ACTIVE',
        accreditedAt: now,
        expiresAt,
        certificateId: cert.id,
      },
    })
    if (app.status !== 'CERTIFIED') {
      await tx.admissionApplication.update({ where: { id: app.id }, data: { status: 'CERTIFIED' } })
    }
    return { profile: created, certificate: cert, newlyActivated: true }
  })

  if (result.newlyActivated) {
    await notify(
      userId,
      'ACADEMIC_RESEARCH',
      'تم تفعيل اعتمادك السنوي كباحث أكاديمي',
      `مرحباً ${app.fullName}! أصبح ملفك كباحث أكاديمي مفعّلاً لمدة ${rules.annualValidityMonths} شهراً. يمكنك الآن فتح تبويب الباحث الأكاديمي للاطلاع على الشهادة والكارنيه ورفع بحوثك العلمية.`,
      'dashboard',
    ).catch(() => {})
    if (app.email) {
      await import('@/lib/mailer')
        .then((m) => m.emailResearcherAccreditationActivated?.(app.email, app.fullName, result.profile.expiresAt, result.certificate?.serial, result.profile.slug))
        .catch(() => {})
    }
    await audit(
      actor || { name: 'System' },
      'ACADEMIC_RESEARCHER_ACTIVATED',
      'AcademicResearcherProfile',
      result.profile.id,
      `${app.fullName} (${app.reference}) — صلاحية حتى ${result.profile.expiresAt.toISOString().slice(0, 10)}`,
    ).catch(() => {})
  }

  return result.profile
}

export async function activateResearchSubmissionAfterReviewPayment(
  client: typeof db,
  paymentId: string,
  actor?: { id?: string | null; name: string } | null,
) {
  const submission = await client.academicResearchSubmission.findFirst({
    where: { reviewPaymentId: paymentId },
    include: { researcher: { select: { id: true, fullName: true, userId: true } } },
  })
  if (!submission) return null
  if (submission.status !== 'AWAITING_REVIEW_FEE') return submission

  const moved = await client.academicResearchSubmission.updateMany({
    where: { id: submission.id, status: 'AWAITING_REVIEW_FEE' },
    data: { status: 'IN_REVIEW' },
  })
  if (moved.count === 0) {
    return client.academicResearchSubmission.findUnique({ where: { id: submission.id } })
  }

  const admins = await client.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
  for (const admin of admins) {
    await notify(
      admin.id,
      'ACADEMIC_RESEARCH',
      'بحث علمي جاهز لتعيين المحكّمين',
      `تمت تسوية رسوم تحكيم البحث «${submission.title}» للباحث ${submission.researcher.fullName}. يمكنك الآن تعيين المحكّمين وإرسال رابط التحكيم من تبويب البحوث الأكاديمية.`,
      'admin',
    ).catch(() => {})
  }
  await notify(
    submission.userId,
    'ACADEMIC_RESEARCH',
    'تم تفعيل طلب التحكيم العلمي لبحثك',
    `تمت تسوية رسوم تحكيم البحث «${submission.title}» وأُحيل للإدارة لتعيين لجنة التحكيم المختصة.`,
    'dashboard',
  ).catch(() => {})
  await audit(
    actor || { name: 'System' },
    'RESEARCH_PEER_REVIEW_FEE_SETTLED',
    'AcademicResearchSubmission',
    submission.id,
    `${submission.title} — تمت تسوية رسوم التحكيم ونقله إلى IN_REVIEW`,
  ).catch(() => {})

  return client.academicResearchSubmission.findUnique({ where: { id: submission.id } })
}

export type PeerReviewReadinessCode =
  | 'NOT_PEER_REVIEW_TRACK'
  | 'FEE_UNSETTLED'
  | 'AWAITING_REVISION'
  | 'NO_CURRENT_VERSION_REVIEWERS'
  | 'CURRENT_VERSION_REVIEW_INCOMPLETE'
  | 'CURRENT_VERSION_NOT_APPROVED'
  | 'READY_TO_PUBLISH'

export interface PeerReviewReadiness {
  canPublish: boolean
  code: PeerReviewReadinessCode
  reason: string
  currentRevision: number
  currentActiveAssignmentsCount: number
  currentPendingCount: number
  currentSubmittedCount: number
  currentApprovedCount: number
  currentNonApprovedCount: number
  previousVersionSubmittedCount: number
}

export function isAssignmentForCurrentSubmissionVersion(
  submission: { revisionNumber: number; fileKey: string },
  assignment: { submissionRevision?: number | null; reviewedFileKey?: string | null },
): boolean {
  return (
    assignment.submissionRevision === submission.revisionNumber &&
    typeof assignment.reviewedFileKey === 'string' &&
    assignment.reviewedFileKey.length > 0 &&
    assignment.reviewedFileKey === submission.fileKey
  )
}

export function evaluatePeerReviewReadiness(
  submission: {
    track: string
    status: string
    revisionNumber: number
    fileKey: string
    reviewFeeCents: number
    reviewPayment?: { status: string } | null
  },
  assignments: Array<{
    status: string
    verdict?: string | null
    submissionRevision?: number | null
    reviewedFileKey?: string | null
  }>,
): PeerReviewReadiness {
  const rev = submission.revisionNumber || 1
  if (submission.track !== 'PEER_REVIEW') {
    return {
      canPublish: true,
      code: 'NOT_PEER_REVIEW_TRACK',
      reason: 'مسار نشر مباشر لبحث محكّم مسبقاً',
      currentRevision: rev,
      currentActiveAssignmentsCount: 0,
      currentPendingCount: 0,
      currentSubmittedCount: 0,
      currentApprovedCount: 0,
      currentNonApprovedCount: 0,
      previousVersionSubmittedCount: 0,
    }
  }

  const currentActive = assignments.filter(
    (a) =>
      a.status !== 'REVOKED' &&
      a.status !== 'SUPERSEDED' &&
      isAssignmentForCurrentSubmissionVersion(submission, a),
  )
  const currentPending = currentActive.filter((a) => a.status === 'PENDING')
  const currentSubmitted = currentActive.filter((a) => a.status === 'SUBMITTED')
  const currentApproved = currentSubmitted.filter((a) => a.verdict === 'APPROVED')
  const currentNonApproved = currentSubmitted.filter((a) => a.verdict !== 'APPROVED')
  const previousVersionSubmitted = assignments.filter(
    (a) => a.status === 'SUBMITTED' && !isAssignmentForCurrentSubmissionVersion(submission, a),
  )

  const base = {
    currentRevision: rev,
    currentActiveAssignmentsCount: currentActive.length,
    currentPendingCount: currentPending.length,
    currentSubmittedCount: currentSubmitted.length,
    currentApprovedCount: currentApproved.length,
    currentNonApprovedCount: currentNonApproved.length,
    previousVersionSubmittedCount: previousVersionSubmitted.length,
  }

  const feeSettled =
    submission.reviewFeeCents === 0 ||
    (submission.reviewPayment ? ['PAID', 'WAIVED'].includes(submission.reviewPayment.status) : false)
  if (!feeSettled) {
    return {
      ...base,
      canPublish: false,
      code: 'FEE_UNSETTLED',
      reason: 'لا يمكن اعتماد ونشر بحث تحكيم قبل تسوية رسوم التحكيم',
    }
  }

  if (submission.status === 'REVISIONS_REQUIRED') {
    return {
      ...base,
      canPublish: false,
      code: 'AWAITING_REVISION',
      reason: 'البحث بانتظار رفع النسخة المعدّلة من الباحث وإعادة تحكيمها قبل النشر',
    }
  }

  if (currentActive.length === 0) {
    return {
      ...base,
      canPublish: false,
      code: 'NO_CURRENT_VERSION_REVIEWERS',
      reason:
        previousVersionSubmitted.length > 0
          ? `قرارات التحكيم السابقة خاصة بنسخة أقدم؛ يجب تعيين محكّمين وإكمال تحكيم النسخة الحالية (#${rev}) قبل النشر`
          : `لم يُعيّن محكّمون للنسخة الحالية (#${rev}) بعد — يجب إكمال التحكيم على النسخة الحالية قبل النشر`,
    }
  }

  if (currentPending.length > 0) {
    return {
      ...base,
      canPublish: false,
      code: 'CURRENT_VERSION_REVIEW_INCOMPLETE',
      reason: `تحكيم النسخة الحالية (#${rev}) لم يكتمل بعد — بانتظار رد ${currentPending.length} محكّم (اكتمل ${currentSubmitted.length} من ${currentActive.length})`,
    }
  }

  if (currentApproved.length === 0 || currentNonApproved.length > 0) {
    return {
      ...base,
      canPublish: false,
      code: 'CURRENT_VERSION_NOT_APPROVED',
      reason: `لا يمكن نشر النسخة الحالية (#${rev}) لعدم اكتمال توصية القبول من المحكّمين (توجد توصية بتعديلات أو رفض)`,
    }
  }

  return {
    ...base,
    canPublish: true,
    code: 'READY_TO_PUBLISH',
    reason: `اكتمل تحكيم النسخة الحالية (#${rev}) بموافقة المحكّمين (${currentApproved.length}/${currentActive.length}) — جاهز للاعتماد والنشر`,
  }
}
