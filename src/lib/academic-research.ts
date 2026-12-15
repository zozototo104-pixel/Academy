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
export const DEFAULT_MIN_REVIEWERS_FOR_PUBLISH = 1
// Initial value only, used while the admin has not saved a threshold yet:
// 30 of the 50 rubric points (60%). The admin panel setting always wins.
export const DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD = 30
export const RESEARCH_RUBRIC_MAX_TOTAL = 50
export const MAX_RESEARCH_FEE_USD = 100000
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

// A researcher certificate's truth is the profile clock, not the stored
// Certificate.valid flag alone: the cron mirrors expiry into that flag for
// plain readers, but a certificate must already read expired before the
// cron runs, must read expired (never revoked) after it, and must read
// valid again the moment a renewal extends expiresAt. Only a real
// revocation (revokedAt, or a revoked/deleted profile) is REVOKED; a bare
// valid=false with no revokedAt is the cron's expiry mirror. Returns null
// when no profile is linked, so callers keep their plain certificate rule.
export function researcherCertificateState(
  cert: { valid: boolean; revokedAt?: Date | string | null },
  profile: { status: string; expiresAt: Date | string; revokedAt?: Date | string | null; deletedAt?: Date | string | null } | null | undefined,
  now = new Date(),
): 'VALID' | 'EXPIRED' | 'REVOKED' | null {
  if (!profile) return null
  if (cert.revokedAt) return 'REVOKED'
  const eff = effectiveResearcherStatus(profile, now)
  if (eff === 'REVOKED' || eff === 'DELETED') return 'REVOKED'
  return eff === 'EXPIRED' ? 'EXPIRED' : 'VALID'
}

// Only the reason the admin wrote for the researcher. Raw admission notes
// can carry internal blocks, so they are never a fallback.
export function extractResearcherRejectionReason(notes: string | null | undefined): string | null {
  const raw = String(notes || '').trim()
  if (!raw) return null
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^سبب الرفض الإداري:\s*(.+)$/)
    if (m?.[1]?.trim()) return m[1].trim()
  }
  return null
}

export function isAcademicResearchIntakeOpen(program: { active: boolean; registrationStatus: string; admissionRules: unknown }): boolean {
  const rules = program.admissionRules
  return program.active && program.registrationStatus === 'OPEN' &&
    !!rules && typeof rules === 'object' && !Array.isArray(rules) &&
    (rules as Record<string, unknown>).researchIntakeApproved === true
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
    minReviewersForPublish: DEFAULT_MIN_REVIEWERS_FOR_PUBLISH,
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
      registrationStatus: 'CLOSED',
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
  // Every research amount/duration below is an admin setting. A constant is
  // only the initial value while no valid setting is stored; invoices that
  // already exist keep the amount snapshotted on them and never re-read this.
  const feeOrInitial = (value: unknown, initial: number): number => {
    const n = Number(value)
    return value !== undefined && value !== null && value !== '' && Number.isFinite(n) && n >= 0 && n <= MAX_RESEARCH_FEE_USD
      ? Math.round(n * 100) / 100
      : initial
  }
  const intOrInitial = (value: unknown, min: number, max: number, initial: number): number => {
    const n = Number(value)
    return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : initial
  }
  const peerReviewFeeUsd = feeOrInitial(raw.peerReviewFeeUsd, DEFAULT_PEER_REVIEW_FEE_USD)
  const fastTrackReviewFeeUsd = feeOrInitial(raw.fastTrackReviewFeeUsd, DEFAULT_FAST_TRACK_REVIEW_FEE_USD)
  const standardReviewDays = intOrInitial(raw.standardReviewDays, 2, 90, DEFAULT_STANDARD_REVIEW_DAYS)
  const fastTrackReviewDays = intOrInitial(raw.fastTrackReviewDays, 1, 30, DEFAULT_FAST_TRACK_REVIEW_DAYS)
  const annualValidityMonths = intOrInitial(raw.annualValidityMonths, 1, 60, DEFAULT_RESEARCHER_VALIDITY_MONTHS)
  const minReviewersForPublish = intOrInitial(raw.minReviewersForPublish, 1, 5, DEFAULT_MIN_REVIEWERS_FOR_PUBLISH)
  const reviewAcceptanceThreshold = intOrInitial(
    raw.reviewAcceptanceThreshold, 5, RESEARCH_RUBRIC_MAX_TOTAL, DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD,
  )
  const accreditationFeeUsd = program.price != null && Number.isFinite(Number(program.price)) && Number(program.price) >= 0
    ? Math.round(Number(program.price) * 100) / 100
    : DEFAULT_RESEARCHER_ACCREDITATION_FEE_USD
  // Renewal has its own admin amount. While the admin has not saved one it
  // follows the accreditation amount, which is exactly the old behaviour.
  const renewalFeeUsd = feeOrInitial(raw.renewalFeeUsd, accreditationFeeUsd)
  return {
    program,
    intakeOpen: isAcademicResearchIntakeOpen(program),
    accreditationFeeUsd,
    peerReviewFeeUsd,
    peerReviewFeeCents: Math.round(peerReviewFeeUsd * 100),
    fastTrackReviewFeeUsd,
    fastTrackReviewFeeCents: Math.round(fastTrackReviewFeeUsd * 100),
    renewalFeeUsd,
    renewalFeeCents: Math.round(renewalFeeUsd * 100),
    reviewAcceptanceThreshold,
    standardReviewDays,
    fastTrackReviewDays,
    annualValidityMonths,
    minReviewersForPublish,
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
  | 'INSUFFICIENT_APPROVED_REVIEWERS'
  | 'READY_TO_PUBLISH'
  | 'DECISION_CLOSED'

export interface PeerReviewReadiness {
  canPublish: boolean
  code: PeerReviewReadinessCode
  reason: string
  currentRevision: number
  minReviewersRequired: number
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
    reviewerId?: string | null
    rubricTotal?: number | null
    submissionRevision?: number | null
    reviewedFileKey?: string | null
  }>,
  minReviewersRequired = DEFAULT_MIN_REVIEWERS_FOR_PUBLISH,
  acceptanceThreshold = DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD,
): PeerReviewReadiness {
  const rev = submission.revisionNumber || 1
  const minRequired = Math.max(1, Math.min(5, Math.round(Number(minReviewersRequired) || DEFAULT_MIN_REVIEWERS_FOR_PUBLISH)))
  if (submission.track !== 'PEER_REVIEW') {
    return {
      canPublish: true,
      code: 'NOT_PEER_REVIEW_TRACK',
      reason: 'مسار نشر مباشر لبحث محكّم مسبقاً',
      currentRevision: rev,
      minReviewersRequired: 0,
      currentActiveAssignmentsCount: 0,
      currentPendingCount: 0,
      currentSubmittedCount: 0,
      currentApprovedCount: 0,
      currentNonApprovedCount: 0,
      previousVersionSubmittedCount: 0,
    }
  }

  const threshold = Math.max(5, Math.min(RESEARCH_RUBRIC_MAX_TOTAL,
    Math.round(Number(acceptanceThreshold) || DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD)))
  // One person, one voice on this version: re-assigning a reviewer who
  // already submitted must never turn one approval into two. Assignments
  // are collapsed per distinct reviewer (a submitted verdict wins over a
  // stray pending duplicate for the same person).
  const byReviewer = new Map<string, (typeof assignments)[number]>()
  assignments
    .filter(
      (a) =>
        a.status !== 'REVOKED' &&
        a.status !== 'SUPERSEDED' &&
        isAssignmentForCurrentSubmissionVersion(submission, a),
    )
    .forEach((a, index) => {
      const key = a.reviewerId ? `reviewer:${a.reviewerId}` : `assignment:${index}`
      const kept = byReviewer.get(key)
      if (!kept || (kept.status !== 'SUBMITTED' && a.status === 'SUBMITTED')) byReviewer.set(key, a)
    })
  const currentActive = Array.from(byReviewer.values())
  const currentPending = currentActive.filter((a) => a.status === 'PENDING')
  const currentSubmitted = currentActive.filter((a) => a.status === 'SUBMITTED')
  // An approval only counts when its own rubric total reaches the admin
  // threshold; a legacy verdict without a rubric total never counts.
  const currentApproved = currentSubmitted.filter(
    (a) => a.verdict === 'APPROVED' && typeof a.rubricTotal === 'number' && a.rubricTotal >= threshold,
  )
  const currentNonApproved = currentSubmitted.filter((a) => !currentApproved.includes(a))
  const previousVersionSubmitted = assignments.filter(
    (a) => a.status === 'SUBMITTED' && !isAssignmentForCurrentSubmissionVersion(submission, a),
  )

  const base = {
    currentRevision: rev,
    minReviewersRequired: minRequired,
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

  if (currentApproved.length < minRequired) {
    return {
      ...base,
      canPublish: false,
      code: 'INSUFFICIENT_APPROVED_REVIEWERS',
      reason: `يلزم اكتمال موافقة ${minRequired} محكّمين على الأقل للنسخة الحالية (#${rev}) قبل النشر — المكتمل حالياً: ${currentApproved.length} من ${minRequired}`,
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

/**
 * The verdict must agree with the reviewer's own scores and the admin
 * acceptance threshold: no approval below it, no outright rejection at or
 * above it. Asking for revisions stays allowed at any total, because a
 * strong paper can still need a specific fix.
 */
export function verdictThresholdError(verdict: string, rubricTotal: number, acceptanceThreshold: number): string | null {
  const threshold = Math.max(5, Math.min(RESEARCH_RUBRIC_MAX_TOTAL,
    Math.round(Number(acceptanceThreshold) || DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD)))
  if (verdict === 'APPROVED' && rubricTotal < threshold) {
    return `لا تتطابق توصية القبول مع درجاتك: المجموع ${rubricTotal}/50 أقل من عتبة القبول المضبوطة من الإدارة (${threshold}/50). راجع الدرجات أو اختر تعديلات مطلوبة أو الرفض.`
  }
  if (verdict === 'REJECTED' && rubricTotal >= threshold) {
    return `لا تتطابق توصية الرفض مع درجاتك: المجموع ${rubricTotal}/50 يبلغ عتبة القبول المضبوطة من الإدارة (${threshold}/50) أو يتجاوزها. راجع الدرجات أو اختر تعديلات مطلوبة.`
  }
  return null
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

// ===== كشف تضارب المصالح للمحكّم (منع تحكيم الباحث لبحثه) =====

export function isReviewerConflictedWithAuthor(
  reviewer: { userId?: string | null; email?: string | null },
  author: { userId?: string | null; emails?: Array<string | null | undefined> },
): boolean {
  if (reviewer.userId && author.userId && reviewer.userId === author.userId) return true
  const revEmail = String(reviewer.email || '').trim().toLowerCase()
  if (!revEmail) return false
  for (const candidate of author.emails || []) {
    if (String(candidate || '').trim().toLowerCase() === revEmail) return true
  }
  return false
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
  if (!profile) return null
  await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE id = ${profile.id} FOR UPDATE`
  const fresh = await tx.academicResearcherProfile.findUnique({ where: { id: profile.id } })
  if (!fresh) return null

  if (fresh.status === 'DELETED' || fresh.status === 'REVOKED') {
    const blockedKey = `RESEARCHER_RENEWAL_BLOCKED_ALERT:${payment.id}`
    const alertClaimed = await tx.$queryRaw<Array<{ key: string }>>`
      INSERT INTO "Setting" ("key", "value", "updatedAt")
      VALUES (${blockedKey}, ${JSON.stringify({ profileId: fresh.id, status: fresh.status, invoiceNo: payment.invoiceNo, at: now.toISOString() })}, ${now})
      ON CONFLICT ("key") DO NOTHING
      RETURNING "key"
    `
    // The settled invoice is spent even though it extended nothing: without
    // this claim, restoring the profile later and retrying the same invoice
    // would extend a second period on top of the restoration. Any refund or
    // manual extension stays a documented admin decision.
    await tx.$queryRaw`
      INSERT INTO "Setting" ("key", "value", "updatedAt")
      VALUES (${`RESEARCHER_RENEWAL_CONSUMED:${payment.id}`}, ${JSON.stringify({ profileId: fresh.id, invoiceNo: payment.invoiceNo, blockedStatus: fresh.status, consumedAt: now.toISOString() })}, ${now})
      ON CONFLICT ("key") DO NOTHING
    `
    if (alertClaimed.length > 0) {
      await tx.auditLog.create({
        data: {
          actorId: actor?.id || null,
          actorName: actor?.name || 'System',
          action: 'RESEARCHER_RENEWAL_BLOCKED_STATUS',
          entity: 'AcademicResearcherProfile',
          entityId: fresh.id,
          details: `تعذر تطبيق فاتورة التجديد ${payment.invoiceNo} لأن حالة ملف الباحث ${fresh.fullName} هي ${fresh.status} — يتطلب مراجعة الإدارة`,
        },
      })
    }
    return {
      blocked: true as const,
      shouldNotifyAdmin: alertClaimed.length > 0,
      profileId: fresh.id,
      userId: fresh.userId,
      fullName: fresh.fullName,
      status: fresh.status,
      invoiceNo: payment.invoiceNo,
      newlyRenewed: false as const,
    }
  }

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
    return { blocked: false as const, profile: fresh, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: false }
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
    return { blocked: false as const, profile: fresh, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: false }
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
  return { blocked: false as const, profile: updated, email: profile.user.email, invoiceNo: payment.invoiceNo, newlyRenewed: true }
}

export async function finishResearcherRenewal(renewed: Awaited<ReturnType<typeof applyResearcherRenewalTx>>) {
  if (!renewed) return null
  if ('blocked' in renewed && renewed.blocked) {
    if (renewed.shouldNotifyAdmin) {
      const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } }).catch(() => [])
      for (const admin of admins) {
        await notify(
          admin.id,
          'ACADEMIC_RESEARCH',
          'تنبيه: فاتورة تجديد مسوّاة لملف باحث ملغى أو محذوف',
          `تمت تسوية فاتورة التجديد (${renewed.invoiceNo}) للباحث ${renewed.fullName}، لكن لم يُمدّد الاعتماد لأن حالة الملف (${renewed.status}). يرجى مراجعة الحالة المالية والإدارية.`,
          '/?view=admin&tab=academic-research',
        ).catch(() => {})
      }
      // The researcher must hear it too, not only a payment receipt.
      await notify(
        renewed.userId,
        'ACADEMIC_RESEARCH',
        'لم يُمدّد اعتمادك رغم تسوية فاتورة التجديد',
        `سُوّيت فاتورة التجديد (${renewed.invoiceNo}) لكن لم يُمدّد الاعتماد لأن حالة ملف الباحث (${renewed.status === 'REVOKED' ? 'ملغى' : 'محذوف'}). يرجى التواصل مع الإدارة لمراجعة الحالة والمبلغ.`,
        '/?view=dashboard&tab=researcher',
      ).catch(() => {})
    }
    return null
  }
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

// ===== إعادة تفعيل / إصلاح الأثر بعد تسوية فاتورة باحث أو تحكيم أو تجديد =====

export async function retryResearcherPaymentSettlement(
  client: typeof db,
  paymentId: string,
  actor?: { id?: string | null; name: string } | null,
): Promise<
  | { ok: true; kind: 'ACCREDITATION' | 'PEER_REVIEW' | 'RENEWAL'; message: string; entityId: string; changed: boolean }
  | { ok: false; status: number; error: string }
> {
  const payment = await client.payment.findUnique({
    where: { id: paymentId },
    include: { admission: { select: { id: true, programId: true, program: true } } },
  })
  if (!payment) return { ok: false, status: 404, error: 'الفاتورة غير موجودة' }
  if (!['PAID', 'WAIVED'].includes(payment.status)) {
    return { ok: false, status: 409, error: 'الفاتورة غير مسددة أو غير معفاة بعد — لا يمكن تنفيذ إعادة التفعيل' }
  }

  if (payment.purpose === 'RESEARCH_PEER_REVIEW') {
    const before = await client.academicResearchSubmission.findFirst({
      where: { reviewPaymentId: payment.id }, select: { id: true, status: true },
    })
    const sub = await activateResearchSubmissionAfterReviewPayment(client, payment.id, actor)
    if (!sub) return { ok: false, status: 404, error: 'لم يتم العثور على بحث مرتبط بهذه الفاتورة' }
    const changed = before?.status === 'AWAITING_REVIEW_FEE' && sub.status !== 'AWAITING_REVIEW_FEE'
    return {
      ok: true, kind: 'PEER_REVIEW', entityId: sub.id, changed,
      message: changed
        ? `تمت إحالة البحث «${sub.title}» إلى مسار التحكيم (${sub.status})`
        : `لا تغيير: أثر هذه الفاتورة مطبّق مسبقاً وحالة البحث «${sub.title}» هي (${sub.status})`,
    }
  }

  if (payment.purpose === 'RESEARCHER_RENEWAL') {
    const rules = await getAcademicResearchRules(client)
    const txRes = await client.$transaction(tx => applyResearcherRenewalTx(tx, payment.id, rules.annualValidityMonths, actor))
    if (!txRes) return { ok: false, status: 404, error: 'لم يتم العثور على ملف باحث مرتبط بفاتورة التجديد' }
    if ('blocked' in txRes && txRes.blocked) {
      await finishResearcherRenewal(txRes)
      return { ok: false, status: 409, error: `لا يمكن تمديد الاعتماد لأن حالة ملف الباحث (${txRes.status}) — استخدم إجراء الاستعادة الإدارية الموثّق إن رغبت` }
    }
    await finishResearcherRenewal(txRes)
    const expStr = txRes.profile.expiresAt.toISOString().slice(0, 10)
    return {
      ok: true,
      kind: 'RENEWAL',
      entityId: txRes.profile.id,
      changed: txRes.newlyRenewed,
      message: txRes.newlyRenewed
        ? `تم تطبيق التجديد السنوي بنجاح حتى ${expStr}`
        : `لا تغيير: التجديد السنوي مطبّق مسبقاً وسارٍ حتى ${expStr}`,
    }
  }

  if (payment.purpose === 'SERVICE_FEE' && payment.admission) {
    const isRes = await isAcademicResearcherAdmission(client, payment.admission)
    if (!isRes) return { ok: false, status: 400, error: 'هذه الفاتورة لا تخص برنامج الباحث الأكاديمي' }
    const alreadyLinked = await client.academicResearcherProfile.findFirst({
      where: { admissionId: payment.admission.id }, select: { id: true },
    })
    const profile = await activateAcademicResearcherFromAdmission(client, payment.admission.id, actor)
    if (!profile) return { ok: false, status: 409, error: 'تعذر تفعيل ملف الباحث الأكاديمي (تحقق من ارتباط الطلب بحساب مستخدم)' }
    return {
      ok: true, kind: 'ACCREDITATION', entityId: profile.id, changed: !alreadyLinked,
      message: alreadyLinked
        ? `لا تغيير: ملف الباحث الأكاديمي «${profile.fullName}» مفعّل مسبقاً لهذا الطلب (${profile.status})`
        : `تم تفعيل ملف الباحث الأكاديمي «${profile.fullName}» (${profile.status})`,
    }
  }

  return { ok: false, status: 400, error: 'نوع الفاتورة غير مشمول بإعادة التفعيل البحثي' }
}

// ===== الفحص المبدئي الذكي الحقيقي لمتن البحث قبل تعيين المحكّمين (عند الطلب فقط — بلا نتائج مزيّفة) =====

export const AI_SCREEN_EXTRACT_MAX_CHARS = 160000
export const AI_SCREEN_SENT_MAX_CHARS = 24000

export type ResearchAiRecommendation = 'ACCEPT' | 'MINOR_REVISIONS' | 'MAJOR_REVISIONS' | 'REJECT'

export const RESEARCH_AI_RECOMMENDATION_AR: Record<ResearchAiRecommendation, string> = {
  ACCEPT: 'قبول مقترح',
  MINOR_REVISIONS: 'تعديلات بسيطة',
  MAJOR_REVISIONS: 'تعديلات جوهرية',
  REJECT: 'رفض مقترح',
}

export interface ResearchAiCriterionReview {
  key: ResearchRubricKey
  labelAr: string
  score: number
  max: number
  justification: string
  evidence: string
}

export interface ResearchAiPreScreenResult {
  /** Rubric total scaled to 100, kept for the existing admin badge. */
  score: number
  rubricTotal: number
  acceptanceThreshold: number
  readinessLabel: 'جاهز للتحكيم' | 'يحتاج استكمال بيانات مبدئية'
  provider: 'ai'
  summary: string
  criteria: ResearchAiCriterionReview[]
  strengths: string[]
  weaknesses: string[]
  requiredRevisions: string[]
  recommendation: ResearchAiRecommendation
  recommendationAr: string
  /** The exact manuscript version this report read; anything else is stale. */
  submissionRevision: number
  reviewedFileKey: string
  manuscriptReader: string
  manuscriptWordCount: number
  manuscriptExtractedChars: number
  manuscriptSentChars: number
  manuscriptExcerptChars: number
  manuscriptTruncated: boolean
  coverageNoteAr: string
  advisoryNoteAr: string
  checklist: Array<{ item: string; passed: boolean; note: string }>
  recommendedReviewerIds: string[]
  recommendedReviewers: Array<{ id: string; name: string; specialty: string | null; reason: string }>
  screenedAt: string
}

export type ResearchAiPreScreenOutcome =
  | { ok: true; result: ResearchAiPreScreenResult }
  | { ok: false; code: 'MANUSCRIPT_UNREADABLE' | 'AI_SCREEN_INCOMPLETE'; error: string }

/** A stored report only speaks for the version it actually read. */
export function isAiPreScreenForCurrentVersion(
  submission: { revisionNumber: number; fileKey: string },
  report: { submissionRevision?: unknown; reviewedFileKey?: unknown } | null | undefined,
): boolean {
  return Boolean(
    report &&
    report.submissionRevision === submission.revisionNumber &&
    typeof report.reviewedFileKey === 'string' &&
    report.reviewedFileKey.length > 0 &&
    report.reviewedFileKey === submission.fileKey,
  )
}

function buildBalancedManuscriptExcerpt(text: string, maxChars = AI_SCREEN_SENT_MAX_CHARS): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  const head = clean.slice(0, Math.floor(maxChars * 0.45))
  const midStart = Math.max(0, Math.floor((clean.length - Math.floor(maxChars * 0.25)) / 2))
  const mid = clean.slice(midStart, midStart + Math.floor(maxChars * 0.25))
  const tail = clean.slice(-Math.floor(maxChars * 0.30))
  return `${head}\n\n[... منتصف البحث ...]\n\n${mid}\n\n[... النتائج والمراجع في نهاية البحث ...]\n\n${tail}`
}

function normalizeForEvidence(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function cleanAiStringList(raw: unknown, maxItems = 6): string[] | null {
  if (!Array.isArray(raw)) return null
  const items = raw
    .filter((v): v is string => typeof v === 'string' && v.trim().length >= 5)
    .map((v) => v.trim().slice(0, 400))
    .slice(0, maxItems)
  return items.length === raw.length || items.length > 0 ? items : null
}

export async function runResearchAiPreScreen(
  submission: {
    title: string
    titleEn?: string | null
    abstract: string
    keywords?: string | null
    specialization?: string | null
    fileKey: string
    revisionNumber: number
    storageProvider: string
    mimeType: string
    fileName: string
    size: number
  },
  activeReviewers: Array<{ id: string; name: string; email?: string | null; userId?: string | null; specialty: string | null; institution: string | null }>,
  options?: {
    authorUserId?: string | null
    authorEmails?: Array<string | null | undefined>
    acceptanceThreshold?: number
    readFile?: (input: { provider: string; key: string; mimeType: string; maxBytes: number }) => Promise<{ buffer: Buffer; mimeType: string } | null>
    aiCompleteJson?: (params: { system: string; history: Array<{ role: 'user' | 'assistant'; text: string }>; maxOutputTokens?: number }) => Promise<string>
  },
): Promise<ResearchAiPreScreenOutcome> {
  const threshold = Math.max(5, Math.min(RESEARCH_RUBRIC_MAX_TOTAL,
    Math.round(Number(options?.acceptanceThreshold) || DEFAULT_REVIEW_ACCEPTANCE_THRESHOLD)))
  // 1) استبعاد أي محكّم لديه تضارب مصالح (المؤلف نفسه) قبل الترشيح
  const eligibleReviewers = activeReviewers.filter(
    (rev) => !isReviewerConflictedWithAuthor(rev, { userId: options?.authorUserId, emails: options?.authorEmails }),
  )

  // 2) قراءة ملف البحث الفعلي واستخراج متنه النصي
  let stored: { buffer: Buffer; mimeType: string } | null = null
  try {
    if (options?.readFile) {
      stored = await options.readFile({
        provider: submission.storageProvider,
        key: submission.fileKey,
        mimeType: submission.mimeType,
        maxBytes: MAX_RESEARCH_FILE_BYTES,
      })
    } else {
      const { readStoredFile } = await import('@/lib/storage')
      stored = await readStoredFile({
        provider: submission.storageProvider,
        key: submission.fileKey,
        mimeType: submission.mimeType,
        maxBytes: MAX_RESEARCH_FILE_BYTES,
      })
    }
  } catch (err: any) {
    return {
      ok: false,
      code: 'MANUSCRIPT_UNREADABLE',
      error: `تعذر تحميل ملف البحث من التخزين للفحص الذكي: ${String(err?.message || err).slice(0, 140)}`,
    }
  }

  if (!stored || !stored.buffer?.length) {
    return {
      ok: false,
      code: 'MANUSCRIPT_UNREADABLE',
      error: 'تعذر العثور على ملف البحث في التخزين؛ لا يمكن تنفيذ فحص ذكي بدون قراءة متن البحث الفعلي.',
    }
  }

  const { extractDocumentText } = await import('@/lib/document-extract')
  const extracted = await extractDocumentText(
    stored.buffer, stored.mimeType || submission.mimeType, submission.fileName, AI_SCREEN_EXTRACT_MAX_CHARS,
  )
  if (!extracted.readable || extracted.text.trim().length < 80) {
    return {
      ok: false,
      code: 'MANUSCRIPT_UNREADABLE',
      error: `تعذر استخراج نص كافٍ من ملف البحث (${extracted.note}). يجب أن يكون الملف قابلاً للقراءة النصية (PDF نصي أو DOCX أو TXT أو RTF) لإتمام الفحص المبدئي الذكي.`,
    }
  }

  const extractedText = extracted.text.trim()
  const manuscriptWordCount = extractedText.split(/\s+/).filter(Boolean).length
  const manuscriptExcerpt = buildBalancedManuscriptExcerpt(extractedText, AI_SCREEN_SENT_MAX_CHARS)
  // Honest coverage: extraction itself is capped, and a long manuscript is
  // sent as a balanced head/middle/tail excerpt. Never claim a full read.
  const extractionCapped = extractedText.length >= AI_SCREEN_EXTRACT_MAX_CHARS
  const excerptTruncated = extractedText.length > AI_SCREEN_SENT_MAX_CHARS
  const manuscriptTruncated = extractionCapped || excerptTruncated
  const coverageNoteAr = manuscriptTruncated
    ? `قراءة جزئية معلنة: استُخرج ${extractedText.length} حرفاً${extractionCapped ? ` (عند حد الاستخراج ${AI_SCREEN_EXTRACT_MAX_CHARS} حرفاً، فقد يكون الملف أطول)` : ''} وأُرسل للمزود مقتطف متوازن من البداية والمنتصف والنهاية (${manuscriptExcerpt.length} حرفاً مع علامات الاقتطاع، وحد المتن فيه ${AI_SCREEN_SENT_MAX_CHARS}) — التقرير لا يدّعي قراءة المتن كاملاً.`
    : `أُرسل متن البحث المستخرج كاملاً (${extractedText.length} حرفاً) دون اقتطاع.`

  // 3) تحكيم مهني متخصص على المتن الحقيقي، بتحقق صارم من شكل الرد وأدلته.
  // لا مزود مفروض هنا: textAiCompleteJson يمر بموجّه الإدارة واختيارها أولاً.
  try {
    const aiFn = options?.aiCompleteJson ?? (await import('@/lib/text-ai')).textAiCompleteJson
    // Reviewer names and institutions never leave the platform: an opaque id
    // and a specialty are enough to nominate.
    const reviewerListText = eligibleReviewers
      .slice(0, 25)
      .map((r) => `- id=${r.id} | تخصص: ${r.specialty || 'عام'}`)
      .join('\n')
    const criteriaSpec = RESEARCH_RUBRIC_CRITERIA
      .map((c) => `"${c.key}" (${c.labelAr}، من ${c.max})`)
      .join('، ')

    const rawJson = await aiFn({
      system:
        `أنت محكّم أكاديمي محترف متخصص في ${submission.specialization || 'مجال هذا البحث'}، تكتب تقرير تحكيم استشارياً للإدارة فقط. تقريرك لا ينشر البحث ولا يلغي المحكّمين البشريين ولا قرار الإدارة، وليس فحص انتحال.\n` +
        'اقرأ متن البحث المرفق فعلياً وأعد كائن JSON صارماً وكاملاً فقط، بلا أي نص خارجه، بهذه الحقول الإلزامية:\n' +
        '{"summary":"ملخص عربي موضوعي من 2-4 جمل مبني على المتن",' +
        '"criteria":[{"key":"originality","score":1-10,"justification":"تبرير عربي محدد للدرجة","evidence":"اقتباس حرفي قصير من متن البحث كما ورد تماماً"}],' +
        '"strengths":["نقطة قوة محددة"],"weaknesses":["نقطة ضعف محددة"],"requiredRevisions":["تعديل مطلوب قابل للتنفيذ"],' +
        '"recommendation":"ACCEPT|MINOR_REVISIONS|MAJOR_REVISIONS|REJECT","recommendedReviewerIds":["id1"]}\n' +
        `يجب أن يحتوي criteria على المعايير الخمسة كلها مرة واحدة بالضبط بهذه المفاتيح: ${criteriaSpec}. ` +
        'كل درجة عدد صحيح من 1 إلى 10، وكل evidence اقتباس حرفي من المتن المرفق لا إعادة صياغة، وكل تبرير يشرح الدرجة بناء على ذلك الدليل. ' +
        'strengths وweaknesses غير فارغتين، وrequiredRevisions غير فارغة ما لم تكن التوصية ACCEPT. ' +
        `عتبة القبول المضبوطة من الإدارة ${threshold}/50: اجعل التوصية متسقة مع مجموع درجاتك. ` +
        'إن كان المتن مقتطفاً فلا تدّعِ قراءة ما لم يصلك، واذكر حدود حكمك في الملخص. رشّح محكّمين من القائمة بمعرفاتهم فقط إن ناسبت تخصصاتهم.',
      history: [{
        role: 'user',
        text:
          `عنوان البحث: ${submission.title}\n` +
          `العنوان الإنجليزي: ${submission.titleEn || 'غير محدد'}\n` +
          `التخصص: ${submission.specialization || 'غير محدد'}\n` +
          `الكلمات المفتاحية: ${submission.keywords || 'غير محددة'}\n` +
          `الملخص:\n${submission.abstract.slice(0, 2000)}\n\n` +
          `حدود التغطية: ${coverageNoteAr}\n` +
          `عدد كلمات المتن المستخرج (${extracted.reader}): ${manuscriptWordCount}\n` +
          `متن البحث${manuscriptTruncated ? ' (مقتطف متوازن)' : ''}:\n${manuscriptExcerpt}\n\n` +
          `معرفات المحكّمين المتاحين وتخصصاتهم (بعد استبعاد المؤلف):\n${reviewerListText || 'لا يوجد محكّمون متاحون'}`,
      }],
      maxOutputTokens: 2200,
    })

    const incomplete = (why: string): ResearchAiPreScreenOutcome => ({
      ok: false,
      code: 'AI_SCREEN_INCOMPLETE',
      error: `استجابة الفحص الذكي غير صالحة (${why}) — لم يتم حفظ تقرير ناقص أو مزيّف. حاول مجدداً أو راجع إعدادات الذكاء.`,
    })
    const cleaned = String(rawJson || '').replace(/^```json\s*|\s*```$/g, '').trim()
    if (!cleaned || cleaned === '{}') return incomplete('استجابة فارغة من المزود')
    let aiOut: Record<string, unknown>
    try {
      const parsed = JSON.parse(cleaned)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return incomplete('الرد ليس كائن JSON')
      aiOut = parsed as Record<string, unknown>
    } catch {
      return incomplete('الرد ليس JSON صالحاً')
    }

    const summaryStr = typeof aiOut.summary === 'string' ? aiOut.summary.trim().slice(0, 1200) : ''
    if (summaryStr.length < 20) return incomplete('ملخص مفقود أو قصير')

    if (!Array.isArray(aiOut.criteria) || aiOut.criteria.length !== RESEARCH_RUBRIC_CRITERIA.length) {
      return incomplete('المعايير الخمسة غير مكتملة')
    }
    const normalizedExcerpt = normalizeForEvidence(manuscriptExcerpt)
    const criteria: ResearchAiCriterionReview[] = []
    for (const spec of RESEARCH_RUBRIC_CRITERIA) {
      const matches = (aiOut.criteria as unknown[]).filter(
        (c: any) => c && typeof c === 'object' && c.key === spec.key,
      ) as Array<Record<string, unknown>>
      if (matches.length !== 1) return incomplete(`معيار ${spec.labelAr} مفقود أو مكرر`)
      const c = matches[0]
      const score = typeof c.score === 'number' && Number.isInteger(c.score) ? c.score : null
      const justification = typeof c.justification === 'string' ? c.justification.trim().slice(0, 800) : ''
      const evidence = typeof c.evidence === 'string' ? c.evidence.trim().slice(0, 500) : ''
      if (score === null || score < 1 || score > spec.max) return incomplete(`درجة ${spec.labelAr} خارج 1-${spec.max}`)
      if (justification.length < 20) return incomplete(`تبرير ${spec.labelAr} مفقود أو قصير`)
      const normalizedEvidence = normalizeForEvidence(evidence)
      if (normalizedEvidence.length < 12 || !normalizedExcerpt.includes(normalizedEvidence)) {
        return incomplete(`دليل ${spec.labelAr} ليس اقتباساً من متن البحث المرسل`)
      }
      criteria.push({ key: spec.key, labelAr: spec.labelAr, score, max: spec.max, justification, evidence })
    }

    const strengths = cleanAiStringList(aiOut.strengths)
    const weaknesses = cleanAiStringList(aiOut.weaknesses)
    const requiredRevisions = cleanAiStringList(aiOut.requiredRevisions, 10)
    if (!strengths?.length) return incomplete('نقاط القوة مفقودة')
    if (!weaknesses?.length) return incomplete('نقاط الضعف مفقودة')
    if (requiredRevisions === null) return incomplete('التعديلات المطلوبة ليست قائمة')
    const recommendation = aiOut.recommendation as ResearchAiRecommendation
    if (!Object.prototype.hasOwnProperty.call(RESEARCH_AI_RECOMMENDATION_AR, String(recommendation))) {
      return incomplete('توصية غير معروفة')
    }
    if (recommendation !== 'ACCEPT' && requiredRevisions.length === 0) {
      return incomplete('توصية بلا تعديلات مطلوبة محددة')
    }
    const rubricTotal = criteria.reduce((sum, c) => sum + c.score, 0)
    if (recommendation === 'ACCEPT' && rubricTotal < threshold) {
      return incomplete(`توصية قبول بمجموع ${rubricTotal}/50 تحت عتبة الإدارة ${threshold}/50`)
    }
    if (recommendation === 'REJECT' && rubricTotal >= threshold) {
      return incomplete(`توصية رفض بمجموع ${rubricTotal}/50 عند عتبة الإدارة ${threshold}/50 أو فوقها`)
    }

    const validReviewerMap = new Map(eligibleReviewers.map((r) => [r.id, r]))
    const recommendedReviewers = Array.isArray(aiOut.recommendedReviewerIds)
      ? Array.from(new Set(aiOut.recommendedReviewerIds.filter((id): id is string => typeof id === 'string' && validReviewerMap.has(id))))
          .slice(0, 3)
          .map((id) => {
            const rev = validReviewerMap.get(id)!
            return {
              id: rev.id,
              name: rev.name,
              specialty: rev.specialty,
              reason: 'ترشيح ذكي مبني على متن البحث وتخصص المحكّم',
            }
          })
      : []

    return {
      ok: true,
      result: {
        score: rubricTotal * 2,
        rubricTotal,
        acceptanceThreshold: threshold,
        readinessLabel: rubricTotal >= threshold ? 'جاهز للتحكيم' : 'يحتاج استكمال بيانات مبدئية',
        provider: 'ai',
        summary: summaryStr,
        criteria,
        strengths,
        weaknesses,
        requiredRevisions,
        recommendation,
        recommendationAr: RESEARCH_AI_RECOMMENDATION_AR[recommendation],
        submissionRevision: submission.revisionNumber,
        reviewedFileKey: submission.fileKey,
        manuscriptReader: extracted.reader,
        manuscriptWordCount,
        manuscriptExtractedChars: extractedText.length,
        manuscriptSentChars: manuscriptExcerpt.length,
        manuscriptExcerptChars: manuscriptExcerpt.length,
        manuscriptTruncated,
        coverageNoteAr,
        advisoryNoteAr: 'تقرير استشاري للإدارة فقط: لا ينشر البحث وحده ولا يلغي المحكّمين البشريين ولا قرار الإدارة.',
        checklist: criteria.map((c) => ({
          item: `${c.labelAr} (${c.score}/${c.max})`,
          passed: c.score * RESEARCH_RUBRIC_CRITERIA.length >= threshold,
          note: c.justification.slice(0, 300),
        })),
        recommendedReviewerIds: recommendedReviewers.map((r) => r.id),
        recommendedReviewers,
        screenedAt: new Date().toISOString(),
      },
    }
  } catch (err: any) {
    return {
      ok: false,
      code: 'AI_SCREEN_INCOMPLETE',
      error: `تعذر إتمام الفحص المبدئي الذكي لمتن البحث: ${String(err?.message || err).slice(0, 160)}. لم يتم حفظ نتيجة مزيّفة.`,
    }
  }
}
