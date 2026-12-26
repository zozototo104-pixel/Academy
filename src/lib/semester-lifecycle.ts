import type { Prisma } from '@prisma/client'
import { enrollmentArchiveMode } from './enrollment-status'
import { getAcademicCohortScopeForEnrollment } from './cohort-curriculum-scope'
import { addDays, getEnrollmentDeadline, getProgramMaxDays, getSemesterUnitWindows, type UnitWindow, enrollmentAcademicStart } from './program-duration'

// دورة حياة الفصل (المرحلة 4): حالة محفوظة لكل (التحاق × فصل). النوافذ
// مشتقة من نفس تقسيم المدة القائم في program-duration (المدة الكلية
// بالتساوي على الفصول، ثم بالتساوي على الوحدات، والباقي للأخير) — لا
// نظام مواعيد موازٍ. الإغلاق حالة خادمية تُختم عند اعتماد النتيجة.
type AnyClient = any

export type SemesterWindow = { semester: number; startAt: Date; endAt: Date }

export function getSemesterWindows(
  enrollmentCreatedAt: Date,
  program: { category?: string | null; maxStudyDays?: number | null; semestersCount?: number | null },
  units: { id: string; semester: number; order: number }[],
  extensionDays = 0,
): SemesterWindow[] {
  const maxDays = getProgramMaxDays(program)
  if (maxDays == null) return []
  const maxUnitSemester = units.length ? Math.max(...units.map((u) => u.semester)) : 1
  const semesterCount = Math.max(maxUnitSemester, program.semestersCount || 0, 1)
  const totalDays = maxDays + Math.max(0, extensionDays || 0)
  const base = Math.floor(totalDays / semesterCount)
  const windows: SemesterWindow[] = []
  let offset = 0
  for (let semester = 1; semester <= semesterCount; semester++) {
    const isLast = semester === semesterCount
    const days = isLast ? totalDays - offset : base
    if (days > 0) {
      windows.push({
        semester,
        startAt: addDays(new Date(enrollmentCreatedAt), offset),
        endAt: addDays(new Date(enrollmentCreatedAt), offset + days),
      })
    }
    offset += days
  }
  return windows
}

export function unitWindowFor(
  enrollmentCreatedAt: Date,
  program: { category?: string | null; maxStudyDays?: number | null; semestersCount?: number | null },
  units: { id: string; semester: number; order: number }[],
  unitId: string,
  extensionDays = 0,
): UnitWindow | null {
  return getSemesterUnitWindows(enrollmentCreatedAt, program, units, extensionDays).find((w) => w.unitId === unitId) ?? null
}

type EnrollmentLike = { id: string; createdAt: Date | string; academicStartedAt: Date | string | null; extensionDays?: number | null; cohortCurriculumVersionId?: string | null }
type ProgramLike = { category?: string | null; maxStudyDays?: number | null; semestersCount?: number | null }

async function loadUnits(client: AnyClient, enrollment: EnrollmentLike & { programId: string }) {
  const { unit } = await getAcademicCohortScopeForEnrollment(client, enrollment)
  return client.unit.findMany({
    where: { programId: enrollment.programId, ...unit },
    select: { id: true, semester: true, order: true },
  })
}

// إنشاء حالات الفصول المفتوحة بنوافذها إن غابت — لا يمسّ حالة قائمة
// أبدًا (وبالأخص لا يعيد فتح فصل مغلق).
export async function ensureSemesterStates(client: AnyClient, enrollment: EnrollmentLike & { programId: string }, program: ProgramLike, options?: { requireExactOpenWindows?: boolean }) {
  const store = (client as AnyClient)?.enrollmentSemesterState
  if (!store?.findUnique || !store?.create) {
    if (options?.requireExactOpenWindows) throw new Error('SEMESTER_STATE_STORE_REQUIRED')
    return []
  }
  const units = await loadUnits(client, enrollment)
  const windows = getSemesterWindows(enrollmentAcademicStart(enrollment), program, units, enrollment.extensionDays || 0)
  const states: any[] = []
  const sameTime = (a: any, b: Date) => a != null && new Date(a).getTime() === b.getTime()
  for (const [i, w] of windows.entries()) {
    // seq2272/2281: no swallowed errors and no stale return — a failed
    // read/create or a lost rebase CAS must abort the caller's
    // transaction instead of committing a half-initialized enrollment.
    const existing = await store.findUnique({
      where: { enrollmentId_semester: { enrollmentId: enrollment.id, semester: w.semester } },
    })
    if (existing) {
      // seq2210: a SUSPENDED_WAITING empty window rebases to OPEN from the
      // official academic start on activation (launch or free switch);
      // any result/approved score/closed stamp is never touched.
      if (store.updateMany && (existing.status === 'SUSPENDED_WAITING' || (existing.status === 'OPEN' && enrollment.academicStartedAt && existing.openedAt && new Date(existing.openedAt) < new Date(enrollment.academicStartedAt))) && !existing.result && !existing.approvedScore && !existing.closedAt) {
        const rebased = await store.updateMany({
          where: { id: existing.id, status: existing.status, result: null, approvedScore: null, closedAt: null },
          data: { status: 'OPEN', openedAt: w.startAt, submissionDeadline: w.endAt, nextSemesterStartsAt: windows[i + 1]?.startAt ?? null },
        })
        if (rebased.count === 1) {
          states.push({ ...existing, status: 'OPEN', openedAt: w.startAt, submissionDeadline: w.endAt, nextSemesterStartsAt: windows[i + 1]?.startAt ?? null })
        } else {
          const fresh = await store.findUnique({
            where: { enrollmentId_semester: { enrollmentId: enrollment.id, semester: w.semester } },
          })
          if (!fresh || fresh.status !== 'OPEN' || !sameTime(fresh.openedAt, w.startAt) || !sameTime(fresh.submissionDeadline, w.endAt)) {
            throw new Error('SEMESTER_STATE_REBASE_FAILED')
          }
          states.push(fresh)
        }
      } else {
        states.push(existing)
      }
      continue
    }
    try {
      const created = await store.create({
        data: {
          enrollmentId: enrollment.id,
          semester: w.semester,
          status: 'OPEN',
          openedAt: w.startAt,
          submissionDeadline: w.endAt,
          nextSemesterStartsAt: windows[i + 1]?.startAt ?? null,
        },
      })
      states.push(created)
    } catch (error: any) {
      if (error?.code !== 'P2002') throw error
      const winner = await store.findUnique({
        where: { enrollmentId_semester: { enrollmentId: enrollment.id, semester: w.semester } },
      })
      if (!winner || winner.status !== 'OPEN' || !sameTime(winner.openedAt, w.startAt) || !sameTime(winner.submissionDeadline, w.endAt)) {
        throw new Error('SEMESTER_STATE_CREATE_CONFLICT')
      }
      states.push(winner)
    }
  }
  if (states.length !== windows.length) throw new Error('SEMESTER_WINDOWS_INCOMPLETE')
  if (options?.requireExactOpenWindows) {
    // At initial/recovered activation NO stale or already graded academic
    // window may escape the transaction, even if its dates are non-null.
    for (const [i, w] of windows.entries()) {
      const state = states[i], next = windows[i + 1]?.startAt ?? null
      if (!state || state.status !== 'OPEN' || state.semester !== w.semester ||
          !sameTime(state.openedAt, w.startAt) || !sameTime(state.submissionDeadline, w.endAt) ||
          (next ? !sameTime(state.nextSemesterStartsAt, next) : state.nextSemesterStartsAt != null)) {
        throw new Error('SEMESTER_STATE_WINDOW_INVALID')
      }
    }
  }
  return states
}

export async function getSemesterState(client: AnyClient, enrollmentId: string, semester: number) {
  const store = (client as AnyClient)?.enrollmentSemesterState
  if (!store?.findUnique) return null
  return store.findUnique({
    where: { enrollmentId_semester: { enrollmentId, semester } },
  })
}

// ختم الإغلاق داخل معاملة الاعتماد نفسها: الحالة والنتيجة والدرجة
// المعتمدة تُحفظ ذرّيًا مع سجل الاعتماد وأحداث الصادر.
export async function closeSemesterState(
  client: AnyClient,
  args: { enrollmentId: string; semester: number; score: number; passed: boolean },
) {
  const store = (client as AnyClient)?.enrollmentSemesterState
  if (!store?.update) return null
  return store.update({
    where: { enrollmentId_semester: { enrollmentId: args.enrollmentId, semester: args.semester } },
    data: {
      status: 'CLOSED',
      closedAt: new Date(),
      result: args.passed ? 'PASSED' : 'FAILED',
      approvedScore: args.score,
    },
  }).catch(() => null)
}

// Only approvals with a stored end are timed renewals. Older program
// extensions continue to use their existing extensionDays.
export async function renewalDeadlineFor(
  client: AnyClient,
  enrollmentId: string,
  semester: number,
  scope?: { userId?: string; programId?: string },
): Promise<Date | null> {
  if (!client.programExtensionRequest?.findFirst) return null
  const hasEnrollmentLookup = typeof client.enrollment?.findUnique === 'function'
  const enrollment = hasEnrollmentLookup
    ? await client.enrollment.findUnique({ where: { id: enrollmentId }, select: { userId: true, programId: true } })
    : null
  if (hasEnrollmentLookup) {
    if (!enrollment) return null
    if (scope?.userId && enrollment.userId !== scope.userId) return null
    if (scope?.programId && enrollment.programId !== scope.programId) return null
  }
  const userId = enrollment?.userId ?? scope?.userId
  const programId = enrollment?.programId ?? scope?.programId
  const where: Record<string, unknown> = {
    enrollmentId,
    status: 'APPROVED',
    validUntil: { not: null },
    OR: [{ semester }, { semester: null }],
  }
  if (userId) where.userId = userId
  if (programId) where.programId = programId
  const grant = await client.programExtensionRequest.findFirst({
    where,
    orderBy: { validUntil: 'desc' },
    select: { validUntil: true },
  })
  return grant?.validUntil ? new Date(grant.validUntil) : null
}

// ===== حارس نوافذ التقديم (المرحلة 4، بندا 2 و5) =====
// المحاولات والتسليمات تجري داخل فتراتها فقط: فصل مغلق ⟸ رفض قاطع؛
// نافذة وحدة منتهية ⟸ رفض إلا بمنحة التماس إعادة فتح معتمدة (المرحلة
// 4C)؛ نافذة فصل منتهية ⟸ رفض. برنامج بلا مدة مضبوطة = لا نظام نوافذ
// (لا يُخترع قيد لم يضبطه المالك).
export type WindowVerdict =
  | { ok: true; closesAt?: Date }
  | { ok: false; closesAt?: Date; code: 'SEMESTER_CLOSED' | 'UNIT_WINDOW_ENDED' | 'SEMESTER_WINDOW_ENDED' | 'PROGRESSION_LOCKED'; message: string }

export async function submissionWindowCheck(
  client: AnyClient,
  args: {
    enrollment: EnrollmentLike & { userId?: string; status?: string; certificateNo?: string | null; renewedUntil?: Date | null; programId: string }
    program: ProgramLike
    semester: number
    unitId?: string | null
    now?: Date
    includeClosesAt?: boolean
    requireVerifiedRead?: boolean
  },
): Promise<WindowVerdict> {
  const now = args.now ?? new Date()
  // بوابة الانتقال (المرحلة 5) هي القفل الأبعد: فصل ٢+ لا يفتح —
  // لا محاولة ولا تسليم — قبل نجاح الفصول السابقة بنتائج معتمدة.
  // تُستدعى دائريًا؟ لا: progression لا يستدعي هذا الحارس.
  if (args.semester > 1 && args.enrollment.userId) {
    const { progressionGate } = await import('./progression')
    const gate = await progressionGate(
      client,
      { id: args.enrollment.id, userId: args.enrollment.userId, programId: args.enrollment.programId },
      args.semester,
      (args.program as any)?.category,
    ).catch(error => {
      if (args.requireVerifiedRead) throw error
      return { open: false, reasons: ['تعذر التحقق من فتح الفصل؛ أعد المحاولة لاحقًا'] }
    })
    if (!gate.open) {
      return {
        ok: false,
        code: 'PROGRESSION_LOCKED',
        message: `الفصل ${args.semester} غير مفتوح بعد: ${gate.reasons[0] || 'نتيجة الفصل السابق غير معتمدة ناجحة'}.`,
      }
    }
  }
  const programEnd = args.enrollment.renewedUntil ?? getEnrollmentDeadline(enrollmentAcademicStart(args.enrollment), args.program, args.enrollment.extensionDays ?? 0)
  const archived = args.enrollment.status && enrollmentArchiveMode({ ...args.enrollment, status: args.enrollment.status, program: args.program }, now)
  if (archived || (args.enrollment.status && !['ACTIVE', 'SUPERVISOR_ASSIGNED', 'COMPLETED'].includes(args.enrollment.status)) || (programEnd && now >= programEnd)) {
    return { ok: false, code: 'SEMESTER_WINDOW_ENDED', message: 'انتهت الدراسة في هذا البرنامج.' }
  }
  const state = await getSemesterState(client, args.enrollment.id, args.semester)
  const approved = await client.semesterResultApproval?.findUnique?.({
    where: { enrollmentId_semester: { enrollmentId: args.enrollment.id, semester: args.semester } }, select: { id: true },
  })
  if (state?.status === 'CLOSED' || approved) {
    return { ok: false, code: 'SEMESTER_CLOSED', message: 'أُغلق هذا الفصل واعتُمدت نتيجته؛ لا تُقبل محاولات أو تسليمات جديدة فيه.' }
  }
  const openUntil = (...dates: (Date | null | undefined)[]): WindowVerdict => {
    if (!args.includeClosesAt) return { ok: true }
    const ends = dates.filter((date): date is Date => !!date && Number.isFinite(date.getTime()))
    return ends.length ? { ok: true, closesAt: new Date(Math.min(...ends.map(date => date.getTime()))) } : { ok: true }
  }
  if (getProgramMaxDays(args.program) == null) return openUntil(programEnd)
  const units = await loadUnits(client, args.enrollment)
  const renewal = await renewalDeadlineFor(client, args.enrollment.id, args.semester, {
    userId: args.enrollment.userId,
    programId: args.enrollment.programId,
  })
  if (renewal && renewal > now) return openUntil(programEnd, renewal)
  const semesterWindow = getSemesterWindows(enrollmentAcademicStart(args.enrollment), args.program, units, args.enrollment.extensionDays || 0)
    .find((w) => w.semester === args.semester)
  const deadline = state?.submissionDeadline ? new Date(state.submissionDeadline) : semesterWindow?.endAt
  if (deadline && now.getTime() >= deadline.getTime()) {
    return { ok: false, code: 'SEMESTER_WINDOW_ENDED', message: 'انتهت فترة هذا الفصل؛ لا تُقبل محاولات أو تسليمات جديدة.' }
  }
  let unitEnd: Date | undefined
  if (args.unitId) {
    const w = unitWindowFor(enrollmentAcademicStart(args.enrollment), args.program, units, args.unitId, args.enrollment.extensionDays || 0)
    if (w && w.endAt > now) unitEnd = w.endAt
    if (w && now.getTime() >= w.endAt.getTime()) {
      // منحة إعادة فتح معتمدة لهذه الوحدة تستثني صاحبها من انتهاء النافذة
      // (داخل فترة الفصل القائمة فقط — يفحصها سطر نافذة الفصل أدناه).
      const grantStore = (client as AnyClient)?.reopenAppeal
      const grant = grantStore?.findFirst
        ? await grantStore.findFirst({
            where: { enrollmentId: args.enrollment.id, unitId: args.unitId, status: 'APPROVED' },
            select: { id: true },
          }).catch(() => null)
        : null
      if (!grant) {
        return { ok: false, ...(args.includeClosesAt ? {closesAt:w.endAt} : {}), code: 'UNIT_WINDOW_ENDED', message: 'انتهت نافذة هذه الوحدة؛ لا تُقبل محاولة جديدة. يمكنك تقديم التماس إعادة فتح من بوابتك ما دام الفصل قائمًا.' }
      }
    }
  }
  return openUntil(programEnd, deadline, unitEnd)
}

// سياق الانضباط بالنوافذ لمسار طالب: التسجيل + البرنامج بشكل موحّد.
export async function windowContextFor(client: AnyClient, userId: string, programId: string) {
  const enrollment = await client.enrollment.findUnique({
    where: { userId_programId: { userId, programId } },
    select: {
      id: true, userId: true, status: true, certificateNo: true, renewedUntil: true, createdAt: true, academicStartedAt: true, extensionDays: true, programId: true, cohortCurriculumVersionId: true,
      program: { select: { category: true, maxStudyDays: true, semestersCount: true } },
    },
  })
  if (!enrollment) return null
  return { enrollment, program: (enrollment as any).program || {} }
}

type Client = Prisma.TransactionClient
const programFields = { category: true, maxStudyDays: true, semestersCount: true } as const

export async function lockStudyEnrollment(tx: Client, enrollmentId: string) {
  await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollmentId} FOR UPDATE`
  return tx.enrollment.findUnique({ where: { id: enrollmentId }, include: { program: { select: programFields } } })
}

type Enrollment = NonNullable<Awaited<ReturnType<typeof lockStudyEnrollment>>>

export function studyDeadline(enrollment: Enrollment) {
  return enrollment.renewedUntil ?? getEnrollmentDeadline(enrollmentAcademicStart(enrollment), enrollment.program, enrollment.extensionDays)
}

// Academic approval seals the official result. A timed renewal acts on an
// elapsed study window and never edits a semester result or its grades.
export async function renewableSemesters(tx: Client, enrollment: Enrollment, now: Date) {
  const end = studyDeadline(enrollment)
  if (enrollmentArchiveMode(enrollment, now) || (end && end <= now)) return []
  const [units, states, approvals, grants] = await Promise.all([
    loadUnits(tx, enrollment),
    tx.enrollmentSemesterState.findMany({ where: { enrollmentId: enrollment.id } }),
    tx.semesterResultApproval.findMany({ where: { enrollmentId: enrollment.id }, select: { semester: true } }),
    tx.programExtensionRequest.findMany({ where: { enrollmentId: enrollment.id,userId:enrollment.userId,programId:enrollment.programId,status:'APPROVED',validUntil:{gt:now} }, select:{semester:true} }),
  ])
  const windows = getSemesterWindows(enrollmentAcademicStart(enrollment), enrollment.program, units, enrollment.extensionDays)
  return windows.filter(w => {
    const state = states.find(s => s.semester === w.semester)
    return (state?.submissionDeadline ?? w.endAt) <= now && state?.status !== 'CLOSED'
      && !approvals.some(a => a.semester === w.semester)
      && !grants.some(g => g.semester === null || g.semester === w.semester)
  }).map(w => w.semester)
}

export async function validateRenewalScope(tx: Client, enrollment: Enrollment, semester: number | null, now: Date) {
  if (!['ACTIVE', 'SUPERVISOR_ASSIGNED', 'EXPIRED'].includes(enrollment.status) || enrollment.certificateNo) {
    return 'هذا التسجيل غير مؤهل للتجديد.'
  }
  const deadline = studyDeadline(enrollment)
  const expired = enrollment.status === 'EXPIRED' || Boolean(deadline && deadline <= now)
  // Permit early extension without introducing a deadline for unlimited programs.
  if (semester === null) return !deadline && !expired ? 'هذا البرنامج بلا مدة محددة للتمديد.' : null
  if (expired) return 'انتهت مدة البرنامج. قدّم طلب تجديد البرنامج.'
  const { lockSemesterDecision } = await import('./semester-decision')
  await lockSemesterDecision(tx, enrollment.id, semester)
  const available = await renewableSemesters(tx, enrollment, now)
  return available.includes(semester) ? null : 'يتاح التجديد بعد انتهاء مدة الفصل وقبل اعتماد نتيجته.'
}

// Approval of a renewal expresses continuation of study, not renewed
// consent to close it. Preserve all sealed results and score snapshots;
// withdraw only undecided, pre-renewal student intents and deadline raises.
// Both renewal routes already hold the enrollment row lock.
export async function withdrawSupersededSemesterRaises(tx: Client, enrollmentId: string, semester: number | null, now: Date) {
  const { lockSemesterDecision } = await import('./semester-decision')
  const rows = await tx.semesterDecision.findMany({
    where: { enrollmentId, ...(semester === null ? {} : { semester }), status: { in: ['INTENT', 'RAISED'] } },
    select: { semester: true }, orderBy: { semester: 'asc' },
  })
  for (const row of rows) {
    await lockSemesterDecision(tx, enrollmentId, row.semester)
    const where = { enrollmentId_semester: { enrollmentId, semester: row.semester } }
    const [approval, state] = await Promise.all([
      tx.semesterResultApproval.findUnique({ where, select: { id: true } }),
      tx.enrollmentSemesterState.findUnique({ where, select: { status: true } }),
    ])
    if (approval || state?.status === 'CLOSED') continue
    await tx.semesterDecision.updateMany({
      where: { enrollmentId, semester: row.semester, status: { in: ['INTENT', 'RAISED'] } },
      data: { status: 'WITHDRAWN', withdrawnAt: now },
    })
  }
  // A previously reviewed but not issued graduation request cannot authorize
  // a certificate on the old academic facts after study is reopened. Preserve
  // the score/snapshot for review; only reset the unissued authorization.
  await tx.graduationRequest?.updateMany?.({
    where: { enrollmentId, status: 'APPROVED' },
    data: { status: 'PENDING', ready: false, decidedAt: null, decidedById: null, decisionNote: null },
  })
}

// A whole-program renewal covers every unsealed semester in this enrollment.
// Supersede only outstanding narrower requests in the same transaction;
// retain their original reason and requested days, never mark them rejected.
export async function supersedePendingSemesterRenewals(tx: Client, enrollmentId: string, actorId: string, now: Date) {
  const enrollment=await tx.enrollment.findUnique({where:{id:enrollmentId},select:{userId:true,programId:true}})
  if(!enrollment)throw Error('RENEWAL_ENROLLMENT_NOT_FOUND')
  const result = await tx.programExtensionRequest.updateMany({
    where: { enrollmentId,userId:enrollment.userId,programId:enrollment.programId,status:'PENDING',semester:{not:null} },
    data: {
      status: 'SUPERSEDED', decidedById: actorId, decidedAt: now,
      adminNote: 'استُبدل الالتماس بتجديد البرنامج كاملًا المعتمد من الإدارة.',
    },
  })
  return result.count
}

export function renewalEnd(now: Date, days: number, semester: number | null, programEnd: Date | null) {
  // Extend a running program from its existing deadline, not from today.
  if (semester === null) return addDays(programEnd && programEnd > now ? programEnd : now, days)
  const requested = addDays(now, days)
  return programEnd && programEnd < requested ? programEnd : requested
}
