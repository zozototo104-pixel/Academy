import { createHash, randomBytes } from 'crypto'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { audit, notify } from '@/lib/notify'
import { createCertificateQrToken, nextCertificateSerial } from '@/lib/certificate-identity'
import { buildServiceAdmissionDefaults, getServiceFlow } from '@/lib/service-flows'

export const ACADEMIC_RESEARCHER_SLUG = 'academic-researcher-accreditation'
export const DEFAULT_RESEARCHER_ACCREDITATION_FEE_USD = 150
export const DEFAULT_PEER_REVIEW_FEE_USD = 100
export const DEFAULT_FAST_TRACK_REVIEW_FEE_USD = 200
export const DEFAULT_STANDARD_REVIEW_DAYS = 14
export const DEFAULT_FAST_TRACK_REVIEW_DAYS = 5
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
  const day = next.getUTCDate()
  next.setUTCMonth(next.getUTCMonth() + Math.max(1, Math.round(months)) + 1, 0)
  next.setUTCDate(Math.min(day, next.getUTCDate()))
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
    fastTrackReviewFeeUsd: DEFAULT_FAST_TRACK_REVIEW_FEE_USD,
    standardReviewDays: DEFAULT_STANDARD_REVIEW_DAYS,
    fastTrackReviewDays: DEFAULT_FAST_TRACK_REVIEW_DAYS,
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
  const fastTrackRaw = Number(raw.fastTrackReviewFeeUsd)
  const fastTrackReviewFeeUsd = Number.isFinite(fastTrackRaw) && fastTrackRaw >= 0
    ? Math.round(fastTrackRaw * 100) / 100
    : DEFAULT_FAST_TRACK_REVIEW_FEE_USD
  const standardDaysRaw = Number(raw.standardReviewDays)
  const standardReviewDays = Number.isFinite(standardDaysRaw) && standardDaysRaw >= 2 && standardDaysRaw <= 90
    ? Math.round(standardDaysRaw)
    : DEFAULT_STANDARD_REVIEW_DAYS
  const fastTrackDaysRaw = Number(raw.fastTrackReviewDays)
  const fastTrackReviewDays = Number.isFinite(fastTrackDaysRaw) && fastTrackDaysRaw >= 1 && fastTrackDaysRaw <= 30
    ? Math.round(fastTrackDaysRaw)
    : DEFAULT_FAST_TRACK_REVIEW_DAYS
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
    fastTrackReviewFeeUsd,
    fastTrackReviewFeeCents: Math.round(fastTrackReviewFeeUsd * 100),
    standardReviewDays,
    fastTrackReviewDays,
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
    return prog?.slug === ACADEMIC_RESEARCHER_SLUG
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
  const isResearcher = app.programId ? app.programRef?.slug === ACADEMIC_RESEARCHER_SLUG : String(app.program || '').includes('الباحث الأكاديمي')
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
    // Serialize initial activation, including the case with no profile yet.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE "userId" = ${userId} FOR UPDATE`
    const existing = await tx.academicResearcherProfile.findUnique({
      where: { userId },
      include: { certificate: true },
    })

    if (existing) {
      // Settlement replay must never renew or restore a previous accreditation.
      if (existing.admissionId === app.id || app.createdAt <= existing.accreditedAt) {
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
          renewalPaymentId: null,
          renewalReminder30dSentAt: null,
          renewalReminder7dSentAt: null,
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
      '/?view=dashboard&tab=researcher',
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
      '/?view=admin&tab=academic-research',
    ).catch(() => {})
  }
  await notify(
    submission.userId,
    'ACADEMIC_RESEARCH',
    'تم تفعيل طلب التحكيم العلمي لبحثك',
    `تمت تسوية رسوم تحكيم البحث «${submission.title}» وأُحيل للإدارة لتعيين لجنة التحكيم المختصة.`,
    '/?view=dashboard&tab=researcher',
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
  | 'DECISION_CLOSED'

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

  if (!['IN_REVIEW', 'SUBMITTED'].includes(submission.status)) {
    return { ...base, canPublish: false, code: 'DECISION_CLOSED', reason: 'حالة البحث لا تسمح باعتماد النشر' }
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

// ===== نموذج التحكيم المعياري (5 معايير × 10 درجات = 50 درجة) =====

export const RESEARCH_RUBRIC_CRITERIA = [
  { key: 'originality', labelAr: 'الأصالة والإضافة العلمية', max: 10 },
  { key: 'methodology', labelAr: 'سلامة المنهجية البحثية', max: 10 },
  { key: 'references', labelAr: 'حداثة التوثيق والمراجع', max: 10 },
  { key: 'resultsClarity', labelAr: 'وضوح النتائج والتحليل', max: 10 },
  { key: 'language', labelAr: 'السلامة اللغوية والتنظيم', max: 10 },
] as const

export type ResearchRubricKey = (typeof RESEARCH_RUBRIC_CRITERIA)[number]['key']
export type ResearchRubricScores = Record<ResearchRubricKey, number>

export function parseAndValidateRubricScores(raw: unknown): { scores: ResearchRubricScores; total: number } | null {
  if (!raw) return null
  let obj: Record<string, unknown> | null = null
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
    } catch {
      return null
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>
  }
  if (!obj) return null

  const scores = {} as ResearchRubricScores
  let total = 0
  for (const c of RESEARCH_RUBRIC_CRITERIA) {
    const val = Number(obj[c.key])
    if (!Number.isFinite(val) || val < 1 || val > c.max) return null
    const rounded = Math.round(val)
    scores[c.key] = rounded
    total += rounded
  }
  return { scores, total }
}

export function parseStoredRubricScores(raw: string | null | undefined): ResearchRubricScores | null {
  const parsed = parseAndValidateRubricScores(raw)
  return parsed ? parsed.scores : null
}

// ===== الرقم البحثي الموثّق (AACT-RES-YYYY-NNNN) =====

export async function generateUniqueResearchPaperSerial(client: DbClient, publishedAt = new Date()): Promise<string> {
  const year = publishedAt.getUTCFullYear()
  const prefix = `AACT-RES-${year}-`
  const latest = await client.academicResearchSubmission.findFirst({
    where: { paperSerial: { startsWith: prefix } },
    orderBy: { paperSerial: 'desc' },
    select: { paperSerial: true },
  })
  let seq = 1
  if (latest?.paperSerial) {
    const tail = Number(latest.paperSerial.slice(prefix.length))
    if (Number.isFinite(tail) && tail >= 1) seq = Math.floor(tail) + 1
  }
  for (let i = 0; i < 20; i++) {
    const candidate = `${prefix}${String(seq + i).padStart(4, '0')}`
    const exists = await client.academicResearchSubmission.findUnique({ where: { paperSerial: candidate }, select: { id: true } })
    if (!exists) return candidate
  }
  return `${prefix}${randomBytes(3).toString('hex').toUpperCase()}`
}

// ===== تنسيق التوثيق العلمي (APA / MLA / Chicago) =====

export function buildAcademicCitations(input: {
  title: string
  titleEn?: string | null
  authorName: string
  authorNameEn?: string | null
  publishedAt?: Date | string | null
  paperSerial?: string | null
  journalVolume?: number | null
  journalIssue?: number | null
  url: string
}): { apa: string; mla: string; chicago: string } {
  const date = input.publishedAt ? new Date(input.publishedAt) : new Date()
  const year = Number.isNaN(date.getTime()) ? new Date().getUTCFullYear() : date.getUTCFullYear()
  const author = input.authorName.trim()
  const title = input.title.trim()
  const journal = 'مجلة الأكاديمية الأمريكية للبحوث المحكّمة (AACT)'
  const volIssue = input.journalVolume && input.journalIssue
    ? `، المجلد ${input.journalVolume}، العدد ${input.journalIssue}`
    : ''
  const serialPart = input.paperSerial ? ` (${input.paperSerial})` : ''

  return {
    apa: `${author}. (${year}). ${title}. ${journal}${volIssue}${serialPart}. ${input.url}`,
    mla: `${author}. "${title}." ${journal}${volIssue}, ${year}${serialPart}, ${input.url}.`,
    chicago: `${author}. "${title}." ${journal}${volIssue} (${year})${serialPart}. ${input.url}.`,
  }
}

// ===== التحقق من روابط ORCID وGoogle Scholar =====

export function sanitizeOrcidId(value: unknown): string | null {
  const raw = String(value || '').trim()
  if (!raw) return null
  const stripped = raw.replace(/^https?:\/\/(www\.)?orcid\.org\//i, '').trim().toUpperCase()
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(stripped)) return null
  return stripped
}

export function sanitizeGoogleScholarUrl(value: unknown): string | null {
  const raw = String(value || '').trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (!/(^|\.)scholar\.google\./i.test(parsed.hostname)) return null
    return parsed.toString().slice(0, 350)
  } catch {
    return null
  }
}

// ===== تجديد الاعتماد السنوي بعد تسوية فاتورة التجديد الذاتي =====

export async function renewAcademicResearcherAfterPayment(
  client: typeof db,
  paymentId: string,
  actor?: { id?: string | null; name: string } | null,
) {
  const rules = await getAcademicResearchRules(client)
  const renewed = await client.$transaction(tx => applyResearcherRenewalTx(tx, paymentId, rules.annualValidityMonths, actor))
  return finishResearcherRenewal(renewed)
}

export async function applyResearcherRenewalTx(
  tx: Prisma.TransactionClient,
  paymentId: string,
  annualValidityMonths: number,
  actor?: { id?: string | null; name: string } | null,
) {
  const now = new Date()
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`
  const payment = await tx.payment.findUnique({ where: { id: paymentId } })
  if (!payment || !payment.userId) return null
  if (payment.purpose !== 'RESEARCHER_RENEWAL') return null
  if (!['PAID', 'WAIVED'].includes(payment.status)) return null

  const profile = await tx.academicResearcherProfile.findUnique({
    where: { userId: payment.userId },
    include: { user: { select: { email: true } } },
  })
  if (!profile || profile.status === 'DELETED' || profile.status === 'REVOKED') return null
  await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE id = ${profile.id} FOR UPDATE`
  const fresh = await tx.academicResearcherProfile.findUnique({ where: { id: profile.id } })
  if (!fresh || fresh.status === 'DELETED' || fresh.status === 'REVOKED') return null

  if (payment.admissionId && payment.admissionId !== fresh.admissionId) return null
  // Atomic single-use claim on this payment inside the exact same DB transaction as the extension.
  const claimKey = `RESEARCHER_RENEWAL_CONSUMED:${payment.id}`
  const claimed = await tx.$queryRaw<Array<{ key: string }>>`
    INSERT INTO "Setting" ("key", "value", "updatedAt")
    VALUES (${claimKey}, ${JSON.stringify({ profileId: fresh.id, invoiceNo: payment.invoiceNo, consumedAt: now.toISOString() })}, ${now})
    ON CONFLICT ("key") DO NOTHING
    RETURNING "key"
  `
  if (claimed.length === 0) {
    return { profile: fresh, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: false }
  }

  // Legacy compatibility guard for renewals recorded before the Setting claim existed.
  const alreadyLogged = await tx.auditLog.findFirst({
    where: {
      action: 'RESEARCHER_SELF_RENEWAL_COMPLETED',
      entityId: fresh.id,
      details: { contains: `فاتورة ${payment.invoiceNo} —` },
    },
    select: { id: true },
  })
  if (alreadyLogged) {
    return { profile: fresh, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: false }
  }

  const baseDate = fresh.expiresAt > now ? fresh.expiresAt : now
  const nextExpiry = addMonthsSafe(baseDate, annualValidityMonths)
  const updated = await tx.academicResearcherProfile.update({
    where: { id: fresh.id },
    data: {
      status: 'ACTIVE',
      expiresAt: nextExpiry,
      renewalReminder30dSentAt: null,
      renewalReminder7dSentAt: null,
      renewalPaymentId: fresh.renewalPaymentId === payment.id ? null : fresh.renewalPaymentId,
    },
  })
  if (fresh.certificateId) {
    await tx.certificate.update({
      where: { id: fresh.certificateId },
      data: { valid: true, revokedAt: null, revokedReason: null, revokedById: null },
    })
  }
  const nextStr = nextExpiry.toISOString().slice(0, 10)
  await tx.auditLog.create({
    data: {
      actorId: actor?.id || null,
      actorName: actor?.name || 'System',
      action: 'RESEARCHER_SELF_RENEWAL_COMPLETED',
      entity: 'AcademicResearcherProfile',
      entityId: updated.id,
      details: `${updated.fullName} — فاتورة ${payment.invoiceNo} — صلاحية حتى ${nextStr}`,
    },
  })
  return { profile: updated, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: true }
}

export async function finishResearcherRenewal(renewed: Awaited<ReturnType<typeof applyResearcherRenewalTx>>) {
  if (!renewed) return null
  if (renewed.newlyRenewed) {
    const nextStr = renewed.profile.expiresAt.toISOString().slice(0, 10)
    await notify(
      renewed.profile.userId,
      'ACADEMIC_RESEARCH',
      'تم تجديد اعتمادك السنوي كباحث أكاديمي ✅',
      `تمت تسوية فاتورة التجديد (${renewed.invoiceNo}) وتمديد صلاحية اعتمادك السنوي حتى ${nextStr}.`,
      '/?view=dashboard&tab=researcher',
    ).catch(() => {})
    if (renewed.email) {
      await import('@/lib/mailer')
        .then((m) => m.emailResearcherRenewed?.(renewed.email, renewed.profile.fullName, renewed.profile.expiresAt))
        .catch(() => {})
    }
  }
  return renewed.profile
}

// ===== الفحص المبدئي الذكي للإدارة قبل تعيين المحكّمين (اختياري وعند الطلب فقط) =====

export interface ResearchAiPreScreenResult {
  score: number
  readinessLabel: 'جاهز للتحكيم' | 'يحتاج استكمال بيانات مبدئية'
  provider: 'ai' | 'heuristic'
  summary: string
  checklist: Array<{ item: string; passed: boolean; note: string }>
  recommendedReviewerIds: string[]
  recommendedReviewers: Array<{ id: string; name: string; specialty: string | null; reason: string }>
  screenedAt: string
}

export async function runResearchAiPreScreen(
  submission: {
    title: string
    titleEn?: string | null
    abstract: string
    keywords?: string | null
    specialization?: string | null
    fileName: string
    size: number
  },
  activeReviewers: Array<{ id: string; name: string; specialty: string | null; institution: string | null }>,
): Promise<ResearchAiPreScreenResult> {
  const titleLen = submission.title.trim().length
  const abstractWords = submission.abstract.trim().split(/\s+/).filter(Boolean).length
  const hasKeywords = Boolean(submission.keywords && submission.keywords.trim().length >= 3)
  const hasSpecialization = Boolean(submission.specialization && submission.specialization.trim().length >= 3)
  const hasMethodologyHint = /منهج|منهجية|عينة|استبانة|تحليل|دراسة|نتائج|methodology|method|analysis|results|sample/i.test(submission.abstract)

  const checklist = [
    { item: 'وضوح العنوان الأكاديمي', passed: titleLen >= 15, note: titleLen >= 15 ? 'عنوان واضح ومناسب' : 'العنوان قصير نسبياً' },
    { item: 'اكتمال الملخص العلمي', passed: abstractWords >= 25, note: `عدد كلمات الملخص: ${abstractWords}` },
    { item: 'وجود الكلمات المفتاحية', passed: hasKeywords, note: hasKeywords ? 'متوفرة ومفهرسة' : 'يُنصح بإضافة كلمات مفتاحية للفهرسة' },
    { item: 'تحديد التخصص العلمي', passed: hasSpecialization, note: hasSpecialization ? String(submission.specialization) : 'غير محدد' },
    { item: 'الإشارة للمنهجية أو النتائج بالملخص', passed: hasMethodologyHint, note: hasMethodologyHint ? 'توجد إشارات منهجية واضحة' : 'يُفضّل توضيح المنهجية والنتائج في الملخص' },
  ]

  // Deterministic specialty matching for active reviewers
  const searchBlob = `${submission.title} ${submission.titleEn || ''} ${submission.specialization || ''} ${submission.keywords || ''} ${submission.abstract}`.toLowerCase()
  const scoredReviewers = activeReviewers
    .map((rev) => {
      const specTokens = String(rev.specialty || '')
        .toLowerCase()
        .split(/[\s،,/-]+/)
        .filter((t) => t.length >= 3)
      let matchScore = 0
      const matchedTokens: string[] = []
      for (const tok of specTokens) {
        if (searchBlob.includes(tok)) {
          matchScore += 2
          matchedTokens.push(tok)
        }
      }
      if (rev.specialty && submission.specialization && rev.specialty.toLowerCase().includes(submission.specialization.toLowerCase())) {
        matchScore += 4
      }
      return { rev, matchScore, matchedTokens }
    })
    .sort((a, b) => b.matchScore - a.matchScore)

  const topMatched = scoredReviewers
    .filter((x) => x.matchScore > 0)
    .slice(0, 3)
    .map((x) => ({
      id: x.rev.id,
      name: x.rev.name,
      specialty: x.rev.specialty,
      reason: x.matchedTokens.length > 0 ? `تطابق في التخصص (${x.matchedTokens.slice(0, 3).join('، ')})` : 'تطابق مباشر مع تخصص البحث',
    }))

  const fallbackReviewers = topMatched.length > 0
    ? topMatched
    : activeReviewers.slice(0, 2).map((r) => ({
        id: r.id,
        name: r.name,
        specialty: r.specialty,
        reason: 'محكّم نشط متاح في الدليل',
      }))

  const passedCount = checklist.filter((c) => c.passed).length
  let score = Math.round((passedCount / checklist.length) * 100)
  let summary = passedCount >= 4
    ? 'البحث مستوفٍ للعناصر المبدئية الأساسية (العنوان، الملخص، التخصص) وجاهز مبدئياً للإحالة إلى لجنة التحكيم المختصة.'
    : 'توجد بعض العناصر المبدئية الناقصة في البيانات الوصفية أو الملخص؛ يُنصح بمراجعتها قبل أو أثناء التحكيم.'
  let provider: 'ai' | 'heuristic' = 'heuristic'
  let recommendedReviewers = fallbackReviewers

  // Try optional AI enrichment if configured (strictly non-blocking, graceful fallback)
  try {
    const { textAiCompleteJson } = await import('@/lib/text-ai')
    const reviewerListText = activeReviewers.slice(0, 25).map((r) => `- id=${r.id} | ${r.name} | تخصص: ${r.specialty || 'عام'}`).join('\n')
    const rawJson = await textAiCompleteJson({
      system: 'أنت مساعد أكاديمي مبدئي للإدارة فقط. قيّم اكتمال البيانات الوصفية وملخص البحث واقترح أنسب المحكّمين من القائمة المتاحة بصيغة JSON فقط: {"score":0-100,"summary":"ملخص عربي موجز من جملتين","recommendedReviewerIds":["id1"]}. لا تصدر قرار قبول أو رفض نهائي.',
      history: [{
        role: 'user',
        text: `عنوان البحث: ${submission.title}\nالتخصص: ${submission.specialization || 'غير محدد'}\nالكلمات المفتاحية: ${submission.keywords || 'غير محددة'}\nالملخص:\n${submission.abstract.slice(0, 1800)}\n\nالمحكّمون المتاحون:\n${reviewerListText || 'لا يوجد محكّمون'}`,
      }],
      maxOutputTokens: 350,
    })
    const aiOut = JSON.parse(String(rawJson || '{}').replace(/^```json\s*|\s*```$/g, '').trim()) as {
      score?: number
      summary?: string
      recommendedReviewerIds?: string[]
    }
    if (aiOut && typeof aiOut === 'object') {
      if (typeof aiOut.score === 'number' && Number.isFinite(aiOut.score)) {
        score = Math.max(0, Math.min(100, Math.round(aiOut.score)))
      }
      if (typeof aiOut.summary === 'string' && aiOut.summary.trim().length >= 15) {
        summary = aiOut.summary.trim().slice(0, 600)
      }
      if (Array.isArray(aiOut.recommendedReviewerIds) && aiOut.recommendedReviewerIds.length > 0) {
        const validSet = new Set(activeReviewers.map((r) => r.id))
        const aiPick = aiOut.recommendedReviewerIds
          .filter((id): id is string => typeof id === 'string' && validSet.has(id))
          .slice(0, 3)
          .map((id) => {
            const rev = activeReviewers.find((r) => r.id === id)!
            return { id: rev.id, name: rev.name, specialty: rev.specialty, reason: 'ترشيح ذكي مطابق لموضوع البحث وتخصص المحكّم' }
          })
        if (aiPick.length > 0) recommendedReviewers = aiPick
      }
      provider = 'ai'
    }
  } catch {
    // Graceful deterministic fallback — never fails when AI providers are unavailable
  }

  return {
    score,
    readinessLabel: score >= 70 ? 'جاهز للتحكيم' : 'يحتاج استكمال بيانات مبدئية',
    provider,
    summary,
    checklist,
    recommendedReviewerIds: recommendedReviewers.map((r) => r.id),
    recommendedReviewers,
    screenedAt: new Date().toISOString(),
  }
}
