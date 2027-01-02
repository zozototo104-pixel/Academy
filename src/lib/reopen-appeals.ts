import { db } from './db'
import { submissionWindowCheck, windowContextFor, renewalDeadlineFor } from './semester-lifecycle'
import { enqueueOutbox } from './outbox'
import { runCursorScan, type ScanOptions } from './cron-scan'

// التماسات إعادة الفتح (المرحلة 4) — نظام مستقل عن التماسات الدرجات:
// الطالب يطلب إعادة فتح تسليم وحدة انتهت نافذتها ما دام فصلها قائمًا
// وغير مغلق؛ الإدارة تبتّ؛ القبول منحةً تُقرأ في حارس النوافذ. لكل
// التماس مهلة بتّ وتصعيد إداري عند التأخر — لا رفض تلقائي أبدًا.
type AnyClient = any

export const REOPEN_APPEAL_DECISION_DAYS = 7

export type ReopenAppealResult =
  | { ok: true; appeal: any }
  | { ok: false; code: 'INVALID_INPUT' | 'ENROLLMENT_NOT_FOUND' | 'UNIT_NOT_FOUND' | 'SEMESTER_CLOSED' | 'APPEAL_ALREADY_PENDING' | 'APPEAL_NOT_FOUND' | 'APPEAL_ALREADY_DECIDED' | 'FORBIDDEN' }

export async function createReopenAppeal(
  client: AnyClient,
  args: { userId: string; unitId?: string | null; programId?: string | null; semester?: number | null; reason: string },
): Promise<ReopenAppealResult> {
  const reason = String(args.reason || '').trim()
  if (!args.userId?.trim() || !reason) return { ok: false, code: 'INVALID_INPUT' }
  let programId = args.programId || null
  let semester = args.semester || null
  let unitId: string | null = args.unitId || null
  if (unitId) {
    const unit = await client.unit.findUnique({ where: { id: unitId }, select: { id: true, programId: true, semester: true } }).catch(() => null)
    if (!unit) return { ok: false, code: 'UNIT_NOT_FOUND' }
    programId = unit.programId
    semester = unit.semester
  }
  if (!programId || !semester || !Number.isInteger(semester) || semester < 1) return { ok: false, code: 'INVALID_INPUT' }
  const enrollment = await client.enrollment.findUnique({
    where: { userId_programId: { userId: args.userId, programId } },
    select: { id: true },
  }).catch(() => null)
  if (!enrollment) return { ok: false, code: 'ENROLLMENT_NOT_FOUND' }
  // The pending check and the create must be atomic per enrollment:
  // ReopenAppeal has no unique constraint, so two concurrent requests
  // could both pass a bare check-then-create and file duplicates. Run
  // both inside one transaction holding a row lock on the enrollment
  // (the payment-waivers/settle-payment pattern) and re-check inside
  // the lock. Clients without transactions (test doubles) keep the
  // previous sequential path.
  const createOnce = async (c: AnyClient): Promise<ReopenAppealResult> => {
    const context = await windowContextFor(c, args.userId, programId)
    if (!context) return { ok: false, code: 'ENROLLMENT_NOT_FOUND' }
    const period = await submissionWindowCheck(c, { ...context, semester })
    if (!period.ok) return { ok: false, code: 'SEMESTER_CLOSED' }
    const store = (c as AnyClient)?.reopenAppeal
    if (!store?.create) return { ok: false, code: 'INVALID_INPUT' }
    const existing = await store.findFirst({
      where: { enrollmentId: enrollment.id, semester, unitId, status: 'PENDING' },
      select: { id: true },
    }).catch(() => null)
    if (existing) return { ok: false, code: 'APPEAL_ALREADY_PENDING' }
    const now = new Date()
    const appeal = await store.create({
      data: {
        enrollmentId: enrollment.id,
        userId: args.userId,
        programId,
        semester,
        unitId,
        reason: reason.slice(0, 2000),
        status: 'PENDING',
        decisionDeadline: new Date(now.getTime() + REOPEN_APPEAL_DECISION_DAYS * 86_400_000),
      },
    })
    return { ok: true, appeal }
  }
  const created: ReopenAppealResult = typeof client.$transaction === 'function'
    ? await client.$transaction(async (tx: AnyClient) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollment.id} FOR UPDATE`
      }
      return createOnce(tx)
    })
    : await createOnce(client)
  if (!created.ok) return created
  const appeal = created.appeal
  const [studentRow, programRow, unitRow] = await Promise.all([
    client.user?.findUnique?.({ where: { id: args.userId }, select: { name: true } }).catch(() => null),
    client.program?.findUnique?.({ where: { id: appeal.programId }, select: { titleAr: true } }).catch(() => null),
    unitId
      ? client.unit?.findUnique?.({ where: { id: unitId }, select: { title: true } }).catch(() => null)
      : Promise.resolve(null),
  ])
  const studentLabel = studentRow?.name ? `الطالب ${studentRow.name}` : 'طالب'
  const programPart = programRow?.titleAr ? ` في برنامج «${programRow.titleAr}»` : ''
  const targetLabel = unitId
    ? (unitRow?.title ? `الوحدة «${unitRow.title}» (الفصل ${semester})` : `وحدة في الفصل ${semester}`)
    : `الفصل ${semester}`
  const compactReason = reason.replace(/\s+/g, ' ').trim()
  const reasonPart = compactReason ? ` — السبب: «${compactReason.length > 110 ? `${compactReason.slice(0, 110)}…` : compactReason}»` : ''
  await enqueueOutbox(client, {
    key: `reopen-appeal-created:${appeal.id}`,
    kind: 'REOPEN_APPEAL_CREATED',
    recipientRole: 'ADMINS',
    title: 'التماس إعادة فتح جديد',
    body: `قدّم ${studentLabel} التماس إعادة فتح تسليم لـ${targetLabel}${programPart}${reasonPart} — البتّ مطلوب قبل ${appeal.decisionDeadline.toISOString().slice(0, 10)}.`,
    link: '/admin?tab=grading-review',
  }).catch(() => {})
  // The unit's canonical programId (not a client-supplied programme) is now
  // known. A student's newest supervisor in another programme must not be
  // notified about this programme's appeal.
  const assigned = await client.admissionApplication?.findFirst?.({
    where: { userId: args.userId, programId: appeal.programId },
    orderBy: [{ supervisorAt: 'desc' }, { createdAt: 'desc' }],
    select: { supervisorId: true },
  }).catch(() => null)
  if (assigned?.supervisorId) {
    await enqueueOutbox(client, {
      key: `reopen-appeal-created-sup:${appeal.id}`,
      kind: 'REOPEN_APPEAL_CREATED',
      recipientUserId: assigned.supervisorId,
      title: 'التماس إعادة فتح من طالبك',
      body: `قدّم ${studentLabel} التماس إعادة فتح تسليم لـ${targetLabel}${programPart}${reasonPart} — القرار للإدارة.`,
      link: '/supervisor?section=review',
    }).catch(() => {})
  }
  return { ok: true, appeal }
}

export async function decideReopenAppeal(
  client: AnyClient,
  args: { appealId: string; actor: { id: string }; approve: boolean; note?: string | null },
): Promise<ReopenAppealResult> {
  return client.$transaction(async (tx:AnyClient):Promise<ReopenAppealResult>=>{
    const store = (tx as AnyClient)?.reopenAppeal
    if (!store?.findUnique || !args.appealId?.trim() || !args.actor?.id?.trim()) return { ok: false, code: 'INVALID_INPUT' }
    const actor = await tx.user.findUnique({ where: { id: args.actor.id }, select: { role: true } })
    if (actor?.role !== 'ADMIN') return { ok: false, code: 'FORBIDDEN' }
    const appeal = await store.findUnique({ where: { id: args.appealId } })
    if (!appeal) return { ok: false, code: 'APPEAL_NOT_FOUND' }
    if (appeal.status !== 'PENDING') return { ok: false, code: 'APPEAL_ALREADY_DECIDED' }
    if (args.approve) {
      const context = await windowContextFor(tx, appeal.userId, appeal.programId)
      if (!context || !(await submissionWindowCheck(tx, { ...context, semester: appeal.semester })).ok) {
        return { ok: false, code: 'SEMESTER_CLOSED' }
      }
    }
    // تحديث مشروط بالحالة: جلسة أخرى حسمت أولًا ⟸ count=0 ونرفض بأمانة.
    const updated = await store.updateMany({
      where: { id: args.appealId, status: 'PENDING' },
      data: {
        status: args.approve ? 'APPROVED' : 'REJECTED',
        decidedById: args.actor.id,
        decidedAt: new Date(),
        decisionNote: args.note ? String(args.note).slice(0, 1000) : null,
      },
    })
    if (!updated || updated.count !== 1) return { ok: false, code: 'APPEAL_ALREADY_DECIDED' }
    const decided = await store.findUnique({ where: { id: args.appealId } })
    if(!decided)throw Error('REOPEN_APPEAL_DECISION_NOT_SAVED')
    const [programRow, unitRow] = await Promise.all([
      tx.program?.findUnique?.({ where: { id: appeal.programId }, select: { titleAr: true } }).catch(() => null),
      appeal.unitId
        ? tx.unit?.findUnique?.({ where: { id: appeal.unitId }, select: { title: true } }).catch(() => null)
        : Promise.resolve(null),
    ])
    const progLabel = programRow?.titleAr ? ` (برنامج «${programRow.titleAr}»)` : ''
    const unitLabel = unitRow?.title ? ` «${unitRow.title}»` : ''
    const notice = await enqueueOutbox(tx, {
      key: `reopen-appeal-decided:${args.appealId}:${args.approve ? 'APPROVED' : 'REJECTED'}`,
      kind: 'REOPEN_APPEAL_DECIDED',
      recipientUserId: appeal.userId,
      title: args.approve ? 'قُبل التماس إعادة الفتح' : 'رُفض التماس إعادة الفتح',
      body: args.approve
        ? `${appeal.unitId == null
            ? `قُبل التماس الفصل ${appeal.semester}${progLabel}: يمكنك تسليم الواجبات غير المرتبطة بوحدة ضمن فترة الفصل القائمة. الوحدات التي انتهت مدتها ما زالت مغلقة؛ يلزم تقديم التماس إعادة فتح مستقل لكل وحدة.`
            : `قُبل التماس إعادة فتح الوحدة${unitLabel}${progLabel}: يمكنك تسليم واجبات هذه الوحدة وتقديم امتحانها ضمن فترة الفصل القائمة، مع مراعاة شروط المحاولات الأخرى.`}${args.note ? ` — ملاحظة الإدارة: ${String(args.note).slice(0, 300)}` : ''}`
        : `رُفض التماس إعادة الفتح (${appeal.unitId == null ? `الفصل ${appeal.semester}` : `الوحدة${unitLabel || ` في الفصل ${appeal.semester}`}`}${progLabel})${args.note ? ` — السبب: ${String(args.note).slice(0, 300)}` : ''}.`,
    })
    if(!notice)throw Error('REOPEN_APPEAL_NOTICE_NOT_SAVED')
    return { ok: true, appeal: decided || appeal }
  })
}

// تصعيد الالتماسات المتأخرة: تنبيه إداري واحد موثّق لكل التماس تجاوز
// مهلة البتّ وما زال معلّقًا — لا رفض تلقائي ولا إغلاق قسري أبدًا.
export async function escalateOverdueReopenAppeals(client: AnyClient, now = new Date(), options: ScanOptions = {}): Promise<number> {
  const store = (client as AnyClient)?.reopenAppeal
  if (!store?.findMany) throw new Error('REOPEN_APPEAL_SCAN_UNAVAILABLE')
  let count = 0
  await runCursorScan<any>(client, {
    key: 'reopen-appeal-escalation', batchSize: 100, limit: 1_000, budgetMs: 8_000, ...options,
    load: (after, take) => store.findMany({
      where: { status: 'PENDING', decisionDeadline: { lt: now }, escalatedAt: null, ...(after ? { id: { gt: after } } : {}) },
      select: { id: true, userId: true, programId: true, unitId: true, semester: true },
      orderBy: { id: 'asc' }, take,
    }),
    process: async (appeal) => {
      const changed = await client.$transaction(async (tx: AnyClient) => {
        const marked = await tx.reopenAppeal.updateMany({
          where: { id: appeal.id, status: 'PENDING', decisionDeadline: { lt: now }, escalatedAt: null },
          data: { escalatedAt: now },
        })
        if (marked?.count !== 1) return false
        const [studentRow, programRow, unitRow] = await Promise.all([
          appeal.userId ? tx.user?.findUnique?.({ where: { id: appeal.userId }, select: { name: true } }).catch(() => null) : Promise.resolve(null),
          appeal.programId ? tx.program?.findUnique?.({ where: { id: appeal.programId }, select: { titleAr: true } }).catch(() => null) : Promise.resolve(null),
          appeal.unitId ? tx.unit?.findUnique?.({ where: { id: appeal.unitId }, select: { title: true } }).catch(() => null) : Promise.resolve(null),
        ])
        const who = studentRow?.name ? ` للطالب ${studentRow.name}` : ''
        const prog = programRow?.titleAr ? ` في برنامج «${programRow.titleAr}»` : ''
        const target = unitRow?.title ? `الوحدة «${unitRow.title}» — الفصل ${appeal.semester}` : `الفصل ${appeal.semester}`
        const notice = await enqueueOutbox(tx, {
          key: `reopen-appeal-escalated:${appeal.id}`,
          kind: 'REOPEN_APPEAL_ESCALATED',
          recipientRole: 'ADMINS',
          title: 'تصعيد: التماس إعادة فتح بلا بتّ',
          body: `تجاوز التماس إعادة فتح${who}${prog} (${target}) مهلة البتّ دون قرار — يحتاج بتًّا إداريًا.`,
          link: '/admin?tab=grading-review',
        })
        if (!notice) throw new Error('REOPEN_APPEAL_NOTICE_NOT_SAVED')
        return true
      })
      if (changed) count++
    },
  })
  return count
}

// ===== منحة إعادة الفتح أمام موعد الواجب =====
// موعد الواجب جدار مستقل عن نافذة الوحدة: تسليم متأخر يُرفض عنده
// ولو كانت نافذة الفصل قائمة. منحة إعادة فتح معتمَدة لهذا الطالب
// ترفع الجدار عنه وحده: منحة وحدته نفسها للواجب المرتبط بوحدة،
// أو منحة فصلية للواجب غير المرتبط بوحدة فقط. فترة الفصل تبقى
// الحد الخارجي — يفحصها حارس النوافذ بعد هذا الفحص في مسار التسليم.
export async function hasApprovedReopenGrant(
  client: AnyClient,
  args: { enrollmentId: string; unitId?: string | null; semester: number },
): Promise<boolean> {
  const renewal = await renewalDeadlineFor(client, args.enrollmentId, args.semester)
  if (renewal && renewal > new Date()) return true
  const store = (client as AnyClient)?.reopenAppeal
  if (!store?.findMany || !args.enrollmentId) return false
  const grants = await store.findMany({
    where: {
      enrollmentId: args.enrollmentId, semester: args.semester,
      unitId: args.unitId ?? null, status: 'APPROVED',
    },
    select: { id: true },
    take: 1,
  }).catch(() => [])
  return grants.length > 0
}
