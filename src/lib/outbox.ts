import { db } from './db'
import { isAactTestEmail } from './prod-safety'
import { emailTemplate, sendEmailDetailed } from './mailer'

// سجل الأحداث الصادرة (المرحلتان 4 و6): إشعارات دورة حياة الطالب لا
// تُرسل نداءات نارية مباشرة؛ تُحفظ كحدث داخل نفس معاملة تغيير الحالة
// بمفتاح عدم تكرار فريد، ويوزّعها الموزّع لاحقًا:
// - داخل المنصة: إنشاء الإشعارات وانقلاب الحدث إلى SENT بمعاملة واحدة
//   ⟹ عدم تكرار مضمون بمفتاح الحدث.
// - البريد: يُطالَب به ذرّيًا قبل الإرسال بحقول مطالبة مستقلة
//   (emailClaimId + emailClaimLeaseUntil — E02) فلا يرسله موزّعان
//   متزامنان، ونتيجة كل مستلم تُحفظ في سجل NotificationOutboxRecipient
//   فور قبول المزوّد لها. مستلم كان قيد الإرسال حين ماتت مطالبة عامل
//   يُقفل UNKNOWN ولا يُعاد إرساله تلقائيًا أبدًا — SMTP بلا مفتاح عدم
//   تكرار، فتلك النافذة تُوسم ولا تُدّعى مضمونة الإغلاق.
type AnyClient = any

export type OutboxEvent = {
  key: string
  kind: string
  recipientUserId?: string | null
  recipientRole?: 'ADMINS' | null
  title: string
  body: string
  link?: string | null
}

export async function enqueueOutbox(client: AnyClient, evt: OutboxEvent) {
  const store = (client as AnyClient)?.notificationOutbox
  if (!store?.create) return null
  const data = {
    idempotencyKey: evt.key,
    kind: evt.kind,
    recipientUserId: evt.recipientUserId ?? null,
    recipientRole: evt.recipientRole ?? null,
    title: evt.title,
    body: evt.body,
    link: evt.link ?? null,
  }
  if (store.createMany && store.findUnique) {
    // ON CONFLICT DO NOTHING keeps an enclosing PostgreSQL transaction usable.
    // Catching P2002 after create() would already have aborted that transaction.
    await store.createMany({ data: [data], skipDuplicates: true })
    const row = await store.findUnique({ where: { idempotencyKey: evt.key } })
    if (!row) throw new Error('OUTBOX_EVENT_NOT_SAVED')
    return row
  }
  try {
    return await store.create({ data })
  } catch (e: any) {
    // مفتاح مكرر = الحدث مسجّل أصلًا: عدم التكرار يعمل، لا خطأ.
    if (e?.code === 'P2002' || /unique/i.test(String(e?.message || ''))) {
      return store.findUnique?.({ where: { idempotencyKey: evt.key } }).catch(() => null) ?? null
    }
    throw e
  }
}

function durableResearchEmail(row: { kind: string }) {
  return ['THESIS','THESIS_ELIGIBLE','DEFENSE','GRADUATION_READY_FOR_REVIEW'].includes(row.kind)
}
const LECTURE_REMINDER_KINDS = ['LECTURE_REMINDER_24H', 'LECTURE_REMINDER_15M'] as const
// Old queued extension notices can contain the original free text. Never
// use their stored body as external email content, even on a retry.
function noticeEmailBody(row: { kind: string; idempotencyKey?: string; body: string }) {
  if (row.kind === 'THESIS' && String(row.idempotencyKey || '').startsWith('thesis-extension:')) {
    return 'يوجد تحديث بخصوص طلب تمديد مهلة بحث التخرج. سجّل الدخول إلى المنصة لمراجعة التفاصيل حسب صلاحياتك.'
  }
  if (row.kind === 'EXCEPTIONAL_REVIEW_OPENED' || row.kind === 'REOPEN_APPEAL_CREATED') {
    return 'يوجد التماس أكاديمي يحتاج إلى المراجعة. سجّل الدخول إلى المنصة لقراءة التفاصيل حسب صلاحياتك.'
  }
  return durableNoticeEmail(row) ? plainNoticeHtml(row.body) : row.body
}
function isLectureReminder(row: { kind: string; idempotencyKey?: string }) {
  return (LECTURE_REMINDER_KINDS as readonly string[]).includes(row.kind) && String(row.idempotencyKey || '').startsWith('lecture-reminder:')
}
function durableNoticeEmail(row: { kind: string; idempotencyKey?: string }) {
  return durableResearchEmail(row) || isLectureReminder(row)
}
function lectureReminderKey(row: any) {
  const match = /^lecture-reminder:([^:]+):(BEFORE_24H|BEFORE_15M):([^:]+)$/.exec(String(row.idempotencyKey || ''))
  return match && !row.recipientRole && match[3] === row.recipientUserId &&
    row.kind === (match[2] === 'BEFORE_24H' ? 'LECTURE_REMINDER_24H' : 'LECTURE_REMINDER_15M') ? match : null
}
async function lockLectureReminderScope(tx: AnyClient, row: any) {
  const match = lectureReminderKey(row)
  if (!match) return false
  const locked = await tx.$queryRaw`SELECT id FROM "LectureSession" WHERE id = ${match[1]} FOR UPDATE`
  return locked.length === 1
}
async function currentLectureReminderRecipient(client: AnyClient, row: any) {
  const match = lectureReminderKey(row)
  if (!match) return false
  const session = await client.lectureSession.findUnique({ where: { id: match[1] }, include: { series: { select: { active: true, programId: true, cohortId: true } } } })
  if (!session?.series?.active || new Date(session.endsAt) <= new Date()) return false
  const { isLecturesEnabledForProgram } = await import('./lectures/config')
  const { dueReminders } = await import('./lectures/reminders')
  if (!isLecturesEnabledForProgram(session.series.programId) ||
      !dueReminders({ ...session, reminder24hSentAt: null, reminder15mSentAt: null }, new Date()).some(kind => kind === match[2])) return false
  const { getLectureRecipientIds } = await import('./lectures/manage')
  const recipients = await getLectureRecipientIds(session.series.programId, session.series.cohortId, client, row.recipientUserId)
  return recipients.includes(row.recipientUserId)
}
function actualRecipient(row: { kind: string }, user: { id: string; email: string; notificationEmail?: string | null; name: string | null }) {
  return { id: user.id, name: user.name, email: durableNoticeEmail(row) ? user.notificationEmail || user.email : user.email }
}
function plainNoticeHtml(value: unknown) {
  return String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
    .replace(/\n/g, '<br>')
}

// A queued reminder is an invitation to a CURRENT appointment, not a
// permanent grant. Revalidate its exact revisions and membership before
// platform delivery and every email attempt. Other historical notices
// (including removal notices) intentionally retain their original recipients.
function isCommitteeReminder(row: any) {
  return row.kind === 'DEFENSE' && String(row.idempotencyKey || '').startsWith('defense-committee-reminder:')
}

// Use the same admission -> thesis lock order as lockedResearch(), which
// serializes cancellation, rescheduling and committee changes. Do not lock
// outbox first: the cancellation path may enqueue events under the research lock.
async function lockCommitteeReminderScope(tx: AnyClient, row: any) {
  const match = /^defense-committee-reminder:([^:]+):(\d+):(\d+):(.+)$/.exec(String(row.idempotencyKey || ''))
  if (!match) return false
  const anchor = await tx.defenseSession.findUnique({ where: { id: match[1] }, select: { thesisId: true } })
  if (!anchor) return false
  const research = await tx.thesisSubmission.findUnique({ where: { id: anchor.thesisId }, select: { userId: true, admissionId: true } })
  if (!research?.admissionId) return false
  const admissions = await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${research.admissionId} AND "userId" = ${research.userId} FOR UPDATE`
  if (admissions.length !== 1) return false
  const theses = await tx.$queryRaw`SELECT id FROM "ThesisSubmission" WHERE id = ${anchor.thesisId} AND "admissionId" = ${research.admissionId} AND "userId" = ${research.userId} FOR UPDATE`
  return theses.length === 1
}

async function currentCommitteeReminderRecipient(client: AnyClient, row: any): Promise<boolean> {
  const match = /^defense-committee-reminder:([^:]+):(\d+):(\d+):(.+)$/.exec(String(row.idempotencyKey || ''))
  if (!match || row.recipientRole || match[4] !== row.recipientUserId) return false
  const committeeRevision = Number(match[2]), lifecycleRevision = Number(match[3])
  if (!Number.isSafeInteger(committeeRevision) || committeeRevision < 1 || !Number.isSafeInteger(lifecycleRevision)) return false
  const now = new Date()
  const session = await client.defenseSession.findFirst({
    where: {
      id: match[1], state: 'SCHEDULED', committeeRevision, lifecycleRevision,
      configuredAt: { not: null }, scheduledAt: { gt: now, lte: new Date(now.getTime() + 24 * 60 * 60_000) },
    },
    select: {
      id: true, admissionId: true, fileVersion: true, planVersion: true, reportGeneration: true,
      title: true, scheduledAt: true, mode: true, meetingUrl: true, location: true, chairUserId: true, quorum: true,
      members: { where: { user: { status: 'ACTIVE', role: { in: ['ADMIN', 'SUPERVISOR'] } } }, select: { userId: true } },
      thesis: { select: {
        userId: true, admissionId: true, status: true, fileVersion: true, planVersion: true, title: true,
        extractionCoverage: true, defenseDate: true, defenseMode: true, defenseMeetingUrl: true, defenseLocation: true,
        defenseStatus: true, defenseCompletedAt: true,
        admission: { select: { userId: true, status: true } },
        defenseSessions: { orderBy: { attempt: 'desc' }, take: 1, select: { id: true } },
      } },
    },
  })
  if (!session) return false
  const thesis = session.thesis, coverage = thesis.extractionCoverage
  const generation = coverage && typeof coverage === 'object' && !Array.isArray(coverage) &&
    coverage.fileVersion === thesis.fileVersion && typeof coverage.reportGeneration === 'string' ? coverage.reportGeneration : null
  const activeMembers = new Set<string>(session.members.map((member: { userId: string }) => member.userId))
  return Boolean(session.admissionId && session.admissionId === thesis.admissionId &&
    thesis.admission?.userId === thesis.userId && thesis.admission?.status === 'SCHEDULED' &&
    thesis.status === 'SCHEDULED' && !thesis.defenseStatus && !thesis.defenseCompletedAt &&
    thesis.defenseSessions[0]?.id === session.id && session.fileVersion === thesis.fileVersion &&
    session.planVersion === thesis.planVersion && session.reportGeneration === generation &&
    session.title === thesis.title && session.scheduledAt.getTime() === thesis.defenseDate?.getTime() &&
    session.mode === thesis.defenseMode && session.meetingUrl === thesis.defenseMeetingUrl && session.location === thesis.defenseLocation &&
    session.quorum && activeMembers.size >= session.quorum && session.chairUserId &&
    activeMembers.has(session.chairUserId) && activeMembers.has(row.recipientUserId))
}

// Offers and mandatory assignments describe a currently actionable title.
// A later withdrawal/release must suppress queued deliveries and retries,
// but must not delete earlier platform notifications or confirmed emails.
// Release notices themselves are historical facts and remain deliverable.
function isCurrentTitleNotice(row: any) {
  const key = String(row.idempotencyKey || '')
  return row.kind === 'THESIS' && (key.startsWith('thesis-title-suggestion:') ||
    /^thesis-mandatory-title:[^:]+:(assigned|supervisor)$/.test(key))
}

async function titleNoticeSource(client: AnyClient, row: any) {
  const key = String(row.idempotencyKey || '')
  const suggestion = /^thesis-title-suggestion:([^:]+)$/.exec(key)
  if (suggestion) {
    const source = await client.thesisTitleSuggestion.findUnique({ where: { id: suggestion[1] },
      select: { admissionId: true, userId: true, programId: true, status: true } })
    return source ? { source, role: 'student', valid: source.status === 'OFFERED' } : null
  }
  const mandatory = /^thesis-mandatory-title:([^:]+):(assigned|supervisor)$/.exec(key)
  if (!mandatory) return null
  const source = await client.thesisTopicRequest.findUnique({ where: { id: mandatory[1] },
    select: { admissionId: true, userId: true, programId: true, status: true, mandatoryPolicyRef: true, mandatoryRevokedAt: true } })
  return source ? { source, role: mandatory[2] === 'supervisor' ? 'supervisor' : 'student',
    valid: source.status === 'APPROVED' && Boolean(source.mandatoryPolicyRef) && !source.mandatoryRevokedAt } : null
}

async function lockTitleNoticeScope(tx: AnyClient, row: any) {
  const notice = await titleNoticeSource(tx, row)
  if (!notice?.source.admissionId) return false
  // The actual title mutation takes this same admission lock first.
  const locked = await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${notice.source.admissionId} FOR UPDATE`
  return locked.length === 1
}

async function currentTitleNoticeRecipient(client: AnyClient, row: any) {
  if (!row.recipientUserId || row.recipientRole) return false
  const notice = await titleNoticeSource(client, row)
  if (!notice?.valid || !notice.source.admissionId) return false
  const { source } = notice
  const admission = await client.admissionApplication.findUnique({ where: { id: source.admissionId },
    select: { userId: true, programId: true, status: true, supervisorId: true } })
  if (!admission || admission.userId !== source.userId || admission.programId !== source.programId ||
      ['REJECTED', 'CERTIFIED'].includes(admission.status)) return false
  return row.recipientUserId === (notice.role === 'supervisor' ? admission.supervisorId : source.userId)
}

// A waitlist opening is actionable only while the campaign remains open
// and the recipient still holds this exact invitation. Treat old queued
// records as actionable notices too, not unconditional historical mail.
function isWaitlistOpening(row: any) {
  return row.kind === 'SCHOLARSHIP_WAITLIST_OPENING'
}
function waitlistOpeningKey(row: any) {
  return /^waitlist-opening:([^:]+):((?:rel|open):.+)$/.exec(String(row.idempotencyKey || ''))
}
async function lockWaitlistOpeningScope(tx: AnyClient, row: any) {
  const match = waitlistOpeningKey(row)
  if (!match) return false
  const entry = await tx.scholarshipWaitlistEntry.findUnique({
    where: { id: match[1] }, select: { definitionId: true },
  })
  if (!entry) return false
  const locked = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${entry.definitionId} FOR UPDATE`
  return locked.length === 1
}
async function currentWaitlistOpeningRecipient(client: AnyClient, row: any): Promise<boolean> {
  const match = waitlistOpeningKey(row)
  if (!match || !row.recipientUserId || row.recipientRole) return false
  if (process.env.SCHOLARSHIP_ORGANIZATION_ENABLED !== '1') return false
  const entry = await client.scholarshipWaitlistEntry.findUnique({
    where: { id: match[1] },
    select: { userId: true, status: true, releaseKey: true, programId: true,
      definition: { select: { active: true, startsAt: true, endsAt: true,
        programs: { select: { programId: true, seats: true } } } } },
  })
  if (!entry || entry.userId !== row.recipientUserId || entry.status !== 'NOTIFIED' || entry.releaseKey !== match[2]) return false
  const campaign = entry.definition
  const now = Date.now()
  return Boolean(campaign?.active &&
    (!campaign.startsAt || new Date(campaign.startsAt).getTime() <= now) &&
    (!campaign.endsAt || new Date(campaign.endsAt).getTime() >= now) &&
    campaign.programs.some((program: { programId: string; seats: number | null }) =>
      program.programId === entry.programId && program.seats != null))
}

// Study notices queued while an enrollment was (wrongfully) ACTIVE must be
// revalidated at dispatch: a waiting enrollment, or a notice predating the
// official academicStartedAt launch, is stale and suppressed. Delivered
// history (Notification rows, SENT ledger entries) is never rewritten.
function studyNoticeEnrollmentId(row: any): string | null {
  const match = /^(?:deadline|student-reminder|enrollment-expired):([^:]+):/.exec(String(row.idempotencyKey || ''))
  return match && !row.recipientRole ? match[1] : null
}
function isEnrollmentExpiredNotice(row: any) {
  return String(row.idempotencyKey || '').startsWith('enrollment-expired:')
}
function isStudyNotice(row: any) { return studyNoticeEnrollmentId(row) !== null }
async function lockStudyNoticeScope(tx: AnyClient, row: any) {
  const enrollmentId = studyNoticeEnrollmentId(row)
  if (!enrollmentId) return false
  const locked = await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollmentId} FOR UPDATE`
  return locked.length === 1
}
async function currentStudyNoticeRecipient(client: AnyClient, row: any) {
  const enrollmentId = studyNoticeEnrollmentId(row)
  if (!enrollmentId || !row.recipientUserId) return false
  const enrollment = await client.enrollment.findUnique({
    where: { id: enrollmentId },
    select: { userId: true, status: true, academicStartedAt: true },
  })
  if (!enrollment || enrollment.userId !== row.recipientUserId) return false
  // closeExpiredEnrollment writes EXPIRED before enqueueing its notice, so
  // a genuine expiry notice requires exactly that status; a stale expiry
  // notice for a waiting (or otherwise non-expired) enrollment is suppressed.
  // Deadline/reminder notices keep requiring a live study status.
  const allowedStatuses = isEnrollmentExpiredNotice(row)
    ? ['EXPIRED']
    : ['ACTIVE', 'SUPERVISOR_ASSIGNED', 'THESIS']
  if (!allowedStatuses.includes(enrollment.status)) return false
  if (enrollment.academicStartedAt && row.createdAt
    && new Date(enrollment.academicStartedAt).getTime() > new Date(row.createdAt).getTime()) return false
  return true
}

function requiresNoticeScopeLock(row: any) {
  return isCommitteeReminder(row) || isCurrentTitleNotice(row) || isWaitlistOpening(row) || isLectureReminder(row) || isStudyNotice(row)
}
async function lockNoticeScope(tx: AnyClient, row: any) {
  if (isLectureReminder(row)) return lockLectureReminderScope(tx, row)
  if (isCommitteeReminder(row)) return lockCommitteeReminderScope(tx, row)
  if (isCurrentTitleNotice(row)) return lockTitleNoticeScope(tx, row)
  if (isWaitlistOpening(row)) return lockWaitlistOpeningScope(tx, row)
  if (isStudyNotice(row)) return lockStudyNoticeScope(tx, row)
  return true
}

async function resolveRecipients(client: AnyClient, row: any): Promise<Array<{ id: string; email: string | null; name: string | null }>> {
  if (isLectureReminder(row) && !await currentLectureReminderRecipient(client, row)) return []
  if (isCommitteeReminder(row) && !await currentCommitteeReminderRecipient(client, row)) return []
  if (isCurrentTitleNotice(row) && !await currentTitleNoticeRecipient(client, row)) return []
  if (isWaitlistOpening(row) && !await currentWaitlistOpeningRecipient(client, row)) return []
  if (isStudyNotice(row) && !await currentStudyNoticeRecipient(client, row)) return []
  if (row.recipientRole === 'ADMINS') {
    const admins = await client.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true, email: true, name: true, notificationEmail: true },
    })
    return admins.filter((a: any) => !isAactTestEmail(a.email)).map((a: any) => actualRecipient(row, a))
  }
  if (row.recipientUserId) {
    const user = await client.user.findUnique({
      where: { id: row.recipientUserId, status: 'ACTIVE' },
      select: { id: true, email: true, name: true, notificationEmail: true },
    })
    if (!user || isAactTestEmail(user.email)) return []
    return [actualRecipient(row, user)]
  }
  return []
}

export const MAX_EMAIL_ATTEMPTS = 5

// E02: مطالبة البريد بحقول مستقلة (emailClaimId/emailClaimLeaseUntil)
// وسجل نتيجة لكل مستلم (NotificationOutboxRecipient). العقد 10 دقائق
// كالسابق؛ المطالبة المنتهية عقدها يتيمة — صاحبها مات قبل الحسم —
// وتُسترد بمطابقة معرّف مطالبتها المرصود (CAS).
const EMAIL_CLAIM_LEASE_MS = 10 * 60 * 1000

// قراءة انتقالية فقط (لا تُكتب أبدًا بعد E02): صفوف كانت مطالَبة
// بالترميز القديم — ختم «EMAIL_CLAIM:<ISO>» وقائمة «EMAIL_SENT_IDS:»
// داخل lastError — وقت نشر هذا الكود تُتبنّى كما هي: حداثتها تُحسب
// من ختمها، ومستلموها المُسلَّمون يُزرعون في السجل من قائمتها، ثم
// تُدار بالحقول الجديدة كبقية الصفوف.
const EMAIL_CLAIM_PREFIX = 'EMAIL_CLAIM:'
const EMAIL_SENT_IDS_PREFIX = 'EMAIL_SENT_IDS:'

function legacyDeliveredRecipientIds(lastError: unknown): Set<string> {
  const line = String(lastError || '').split('\n').find((part) => part.startsWith(EMAIL_SENT_IDS_PREFIX))
  if (!line) return new Set()
  try {
    const ids = JSON.parse(line.slice(EMAIL_SENT_IDS_PREFIX.length))
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length <= 128) : [])
  } catch { return new Set() }
}

function legacyEmailClaimIsStale(row: any, now = Date.now()) {
  const firstLine = String(row?.lastError || '').split('\n')[0]
  if (!firstLine.startsWith(EMAIL_CLAIM_PREFIX)) return true
  const claimedAt = Date.parse(firstLine.slice(EMAIL_CLAIM_PREFIX.length))
  return !Number.isFinite(claimedAt) || now - claimedAt > EMAIL_CLAIM_LEASE_MS
}

function emailClaimIsLive(row: any, now = Date.now()) {
  if (row?.emailStatus !== 'SENDING') return false
  if (row.emailClaimId) {
    return row.emailClaimLeaseUntil ? new Date(row.emailClaimLeaseUntil).getTime() > now : false
  }
  // مطالبة بالترميز القديم (بلا حقول): حداثتها من ختم lastError.
  return !legacyEmailClaimIsStale(row, now)
}

export async function dispatchOutboxBatch(client: AnyClient = db, limit = 50, eventIds?: string[], deadlineMs = Number.POSITIVE_INFINITY): Promise<{ platformSent: number; emailsSent: number; emailsFailed: number; errors: number }> {
  const store = (client as AnyClient)?.notificationOutbox
  if (!store?.findMany) throw new Error('OUTBOX_STORE_UNAVAILABLE')
  const eventFilter = eventIds === undefined ? {} : { id: { in: eventIds } }
  let platformSent = 0
  let emailsSent = 0
  let emailsFailed = 0
  let errors = 0

  // ١) المنصة: إنشاء الإشعارات وانقلاب الحالة بمعاملة واحدة لكل حدث.
  const pending = await store.findMany({
    where: { status: 'PENDING', ...eventFilter },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })
  for (const row of pending) {
    if (Date.now() >= deadlineMs) break
    try {
      const delivered = await client.$transaction(async (tx: AnyClient) => {
        // Resolve actionable notices under the same lock as cancellation.
        const recipients = requiresNoticeScopeLock(row) && !await lockNoticeScope(tx, row)
          ? [] : await resolveRecipients(tx, row)
        // Claim before creating notifications, with a conditional write inside
        // the same transaction. Concurrent dispatchers can see the same PENDING
        // row, but only one can transition it to SENT.
        const claim = await tx.notificationOutbox.updateMany({
          where: { id: row.id, status: 'PENDING' },
          data: !recipients.length && (isLectureReminder(row) || isStudyNotice(row))
            ? { status: 'SKIPPED', emailStatus: 'SKIPPED' }
            : { status: 'SENT', sentAt: new Date(), ...(recipients.length ? {} : { emailStatus: 'SKIPPED' }) },
        })
        if (claim.count !== 1) return false
        if (recipients.length) {
          await tx.notification.createMany({
            data: recipients.map((r) => ({ userId: r.id, type: row.kind, title: row.title, body: row.body, link: row.link ?? undefined })),
          })
        }
        return recipients.length > 0 || !(isLectureReminder(row) || isStudyNotice(row))
      })
      if (delivered) platformSent++
    } catch (e) {
      errors++
      // A failed transaction rolls back both the status change and all
      // notifications. Leave the event PENDING for the next cron run.
      console.error('outbox platform dispatch failed', row.id, e)
    }
  }

  // ٢) البريد: محاولات موثّقة للمنصّة المُسلَّمة التي بريدها لم يُحسم.
  // تُرشَّح أيضًا صفوف SENDING (مطالبات سابقة) وتُفحص حداثة عقدها.
  const ledger = (client as AnyClient)?.notificationOutboxRecipient
  const emailDue = await store.findMany({
    where: {
      ...eventFilter,
      AND: [{ OR: [{ status: 'SENT' }, { status: 'PENDING', kind: { in: [...LECTURE_REMINDER_KINDS] } }] }],
      OR: [
        { emailStatus: { in: ['PENDING', 'FAILED'] }, emailAttempts: { lt: MAX_EMAIL_ATTEMPTS } },
        { emailStatus: 'SENDING' },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })
  for (const row of emailDue) {
    if (Date.now() >= deadlineMs) break
    if (emailClaimIsLive(row)) continue
    if (row.emailStatus !== 'SENDING' && row.emailStatus !== 'PENDING' && row.emailStatus !== 'FAILED') continue
    const recoveringLastAttempt = row.emailStatus === 'SENDING' && row.emailAttempts >= MAX_EMAIL_ATTEMPTS
    // A lookup outage is not an empty recipient list: leave the email
    // PENDING/FAILED for the next cron tick and continue with other events.
    // يحدث البحث قبل المطالبة عمدًا: انقطاع البحث لا يحرق محاولة ولا
    // يترك مطالبة معلّقة.
    const resolved = await resolveRecipients(client, row).catch((e: unknown) => {
      errors++
      console.error('outbox email recipient lookup failed', row.id, e)
      return null
    })
    if (resolved === null) continue
    // مستلمو الترميز القديم المُسلَّمون فعلًا (يُقرؤون قبل المطالبة لأن
    // المطالبة تمسح lastError) — يُزرعون SENT في السجل عند التبنّي.
    const legacyDeliveredIds = legacyDeliveredRecipientIds(row.lastError)
    // المطالبة الذرية بحقول مستقلة: انقلاب مشروط واحد فقط ينجح بين
    // الموزّعين؛ استرداد مطالبة ميتة مشروط بمعرّفها المرصود (أو بختمها
    // القديم للصفوف السابقة لـE02).
    const claimId = `claim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    const claimOr: any[] = []
    if (row.emailStatus !== 'SENDING') claimOr.push({ emailStatus: row.emailStatus, emailAttempts: row.emailAttempts })
    if (row.emailStatus === 'SENDING' && row.emailClaimId) {
      claimOr.push({ emailStatus: 'SENDING', emailClaimId: row.emailClaimId, emailClaimLeaseUntil: { lt: new Date() } })
    } else if (row.emailStatus === 'SENDING') {
      claimOr.push({ emailStatus: 'SENDING', emailClaimId: null, lastError: row.lastError ?? null })
    }
    const claim = await store.updateMany({
      where: { id: row.id, OR: claimOr },
      data: {
        emailStatus: 'SENDING',
        ...(recoveringLastAttempt ? {} : { emailAttempts: { increment: 1 } }),
        emailClaimId: claimId,
        emailClaimLeaseUntil: new Date(Date.now() + EMAIL_CLAIM_LEASE_MS),
        lastError: legacyDeliveredIds.size ? row.lastError : null,
      },
    }).catch((error: unknown) => {
      errors++
      console.error('outbox email claim failed', row.id, error)
      return { count: 0 }
    })
    if ((claim as any)?.count !== 1) continue
    const finalizeClaim = async (finalStatus: string, finalError: string | null, retryLedger = false, requiresManualReview = false) => {
      const finalized = await store.updateMany({
        where: { id: row.id, emailStatus: 'SENDING', emailClaimId: claimId },
        data: { emailStatus: finalStatus, lastError: finalError, emailClaimId: null, emailClaimLeaseUntil: null,
          ...(requiresManualReview ? { emailAttempts: MAX_EMAIL_ATTEMPTS } : retryLedger ? { emailAttempts: row.emailAttempts } : {}) },
      }).catch(() => ({ count: 0 }))
      if ((finalized as any)?.count !== 1) {
        errors++
        // مطالبتنا استُردت أثناء الإرسال الطويل؛ المالك الجديد يحسم.
        console.error('outbox email finalize lost claim', row.id)
        return false
      }
      if (finalStatus === 'SENT') emailsSent++
      else if (finalStatus === 'FAILED') emailsFailed++
      return true
    }
    const recipients = resolved.filter((r) => r.email)
    if (!recipients.length && !recoveringLastAttempt && !durableNoticeEmail(row)) {
      await finalizeClaim('SKIPPED', null)
      continue
    }
    let sendingStarted = false
    try {
      // تبنّي أيتام المطالبة الميتة: من كان PROCESSING حين مات عاملها
      // نتيجته مجهولة بنيويًا (قُبلت ربما ولم تُحفظ) — يُقفل UNKNOWN ولا
      // يُعاد إرساله تلقائيًا أبدًا.
      await ledger.updateMany({
        where: { outboxId: row.id, status: 'PROCESSING' },
        data: { status: 'UNKNOWN', lastError: 'CLAIM_EXPIRED_WHILE_SENDING' },
      })
      // ضمان صفوف السجل لكل مستلم حالي (موجودة تبقى بحالتها: SENT لا
      // يُرسل ثانية، وFAILED يُعاد ضمن هذه المطالبة، وUNKNOWN لا يُلمس).
      await ledger.createMany({
        data: recipients.map((r) => ({ outboxId: row.id, recipientUserId: r.id, email: r.email as string })),
        skipDuplicates: true,
      })
      if (legacyDeliveredIds.size) {
        await ledger.updateMany({
          where: { outboxId: row.id, recipientUserId: { in: [...legacyDeliveredIds] }, status: 'PENDING' },
          data: { status: 'SENT', sentAt: new Date(), lastError: 'LEGACY_CHECKPOINT' },
        })
      }
      if (recoveringLastAttempt) {
        // Reconcile only. The last worker may have reached SMTP before it died.
        const rows = await ledger.findMany({ where: { outboxId: row.id } })
        const needsReview = rows.some((entry: any) => !['SENT', 'SKIPPED'].includes(entry.status))
        const delivered = rows.some((entry: any) => entry.status === 'SENT')
        await finalizeClaim(needsReview ? 'FAILED' : delivered ? 'SENT' : 'SKIPPED',
          needsReview ? 'FINAL_ATTEMPT_REQUIRES_REVIEW' : null)
        continue
      }
      const due = await ledger.findMany({
        where: { outboxId: row.id, status: { in: ['PENDING', 'FAILED'] } },
        orderBy: { createdAt: 'asc' },
      })
      for (const entry of due) {
        // A saved delivery record is not a permanent grant. Recheck current
        // identity and address before retrying. Never redirect an old email.
        const pickRecipient = async (tx: AnyClient, lockScope: boolean) => {
          // Linearization point: cancellation and the durable decision to start
          // an SMTP attempt use the same registration/research locks. Never hold
          // a database transaction open across an external network send.
          const current = lockScope && !await lockNoticeScope(tx, row)
            ? [] : await resolveRecipients(tx, row)
          if (!current.some(r => r.id === entry.recipientUserId && r.email === entry.email)) {
            await tx.notificationOutboxRecipient.updateMany({ where: { id: entry.id, status: { in: ['PENDING','FAILED'] } },
              data: { status: 'SKIPPED', lastError: 'RECIPIENT_SCOPE_OR_ADDRESS_CHANGED' } })
            return { count: 0 }
          }
          return tx.notificationOutboxRecipient.updateMany({
            where: { id: entry.id, status: { in: ['PENDING', 'FAILED'] } },
            data: { status: 'PROCESSING', attempts: { increment: 1 } },
          })
        }
        const picked = requiresNoticeScopeLock(row)
          ? await client.$transaction((tx: AnyClient) => pickRecipient(tx, true))
          : await pickRecipient(client, false)
        if ((picked as any)?.count !== 1) continue
        let sendError: string | null = null
        sendingStarted = true
        const input = { to: entry.email, subject: row.title, event: row.kind,
          html: emailTemplate(row.title, noticeEmailBody(row)) }
        const status = await (durableNoticeEmail(row)
          ? sendEmailDetailed({ ...input, deliveryPolicy: 'DURABLE_EXACT' })
          : sendEmailDetailed(input)).catch((e: any) => {
          sendError = durableNoticeEmail(row) ? 'NOTICE_EMAIL_TRANSPORT_UNCONFIRMED' : String(e?.message || e)
          return durableNoticeEmail(row) ? 'UNKNOWN' as const : 'FAILED' as const
        })
        // نقطة الحفظ بعد قبول المزوّد مباشرة وقبل المستلم التالي: نتيجة
        // هذا المستلم صارت دائمة في سجله، فموت العامل الآن لا يكرّره.
        await ledger.update({
          where: { id: entry.id },
          data: status === 'SENT'
            ? { status: 'SENT', sentAt: new Date(), lastError: null }
            : status === 'SKIPPED'
              ? { status: 'SKIPPED', lastError: null }
              : status === 'UNKNOWN'
                ? { status: 'UNKNOWN', lastError: 'RECIPIENT_DELIVERY_UNCONFIRMED' }
                : { status: 'FAILED', lastError: (sendError || 'send failed').slice(0, 1000) },
        }).catch((e: unknown) => {
          errors++
          // تعذّر حفظ النتيجة: يبقى الصف PROCESSING فيُقفل UNKNOWN عند
          // استرداد المطالبة بدل أن يُعاد إرساله على عماه.
          console.error('outbox email recipient checkpoint failed', row.id, entry.id, e)
        })
      }
      // الحسم من حالة السجل النهائية لا من ذاكرة الحلقة.
      const finalRows = await ledger.findMany({ where: { outboxId: row.id } })
      const recordedIds = new Set(finalRows.map((entry: any) => entry.recipientUserId))
      if (recipients.some((recipient) => !recordedIds.has(recipient.id))) {
        throw new Error('INCOMPLETE_RECIPIENT_LEDGER')
      }
      if (finalRows.some((entry: any) => entry.status === 'PENDING' || entry.status === 'PROCESSING')) {
        // بقي عمل غير محسوم (صف تعذّر حفظ نتيجته): تبقى المطالبة حتى
        // ينتهي عقدها فيُسترد ويُقفل المجهول UNKNOWN — لا حسم كاذب.
        continue
      }
      const failedRow = finalRows.find((entry: any) => entry.status === 'FAILED')
      const uncertain = durableNoticeEmail(row) && finalRows.some((entry: any) => entry.status === 'UNKNOWN')
      const anyDelivered = finalRows.some((entry: any) => entry.status === 'SENT' || (!durableNoticeEmail(row) && entry.status === 'UNKNOWN'))
      const finalStatus = failedRow || uncertain ? 'FAILED' : anyDelivered ? 'SENT' : 'SKIPPED'
      // Never label uncertainty as success. Definitively failed recipients
      // may still retry; UNKNOWN recipients remain untouched. Once only
      // unknowns remain, close automatic attempts and require manual review.
      await finalizeClaim(finalStatus, uncertain ? 'RECIPIENT_DELIVERY_UNKNOWN_REQUIRES_REVIEW' :
        failedRow ? String(failedRow.lastError || 'send failed').slice(0, 1000) : null, false, uncertain && !failedRow)
    } catch (error) {
      console.error('outbox recipient ledger unavailable', row.id, error)
      const checkpoint = legacyDeliveredIds.size ? '\n' + EMAIL_SENT_IDS_PREFIX + JSON.stringify([...legacyDeliveredIds]) : ''
      if (recoveringLastAttempt || sendingStarted) {
        // A provider attempt cannot be refunded by a later ledger failure.
        // Keep the lease recoverable, including the fifth attempt, so its
        // saved or uncertain outcomes are reconciled before finalization.
        errors++
      } else {
        await finalizeClaim('FAILED', 'RECIPIENT_LEDGER_UNAVAILABLE' + checkpoint, true)
      }
    }
  }
  return { platformSent, emailsSent, emailsFailed, errors }
}
