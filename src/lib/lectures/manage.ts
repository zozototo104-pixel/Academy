import { allowsLiveLectures } from './live-mode'
import { enrollmentArchiveMode, studyPeriodFields } from '../enrollment-status'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { sendEmail } from '@/lib/mailer'
import { isLecturesEnabledForProgram } from './config'
import { safeAuditDetails } from './audit'
import { activatedCohortWhere } from './cohort-audience'

// Authenticated actor allowed to manage lectures at all; per-series and
// per-program scope is checked separately on every action.
export async function requireLectureManager(): Promise<LectureActor> {
  const user = await requireUser()
  if (user.role !== 'ADMIN' && user.role !== 'SUPERVISOR') throw new Error('UNAUTHORIZED')
  return user
}

// Server-side management rules for lectures. Authority comes from the
// existing roles (ADMIN manages everything) plus series ownership: a
// SUPERVISOR manages only series where he is the assigned supervisor, and
// only programs where he supervises at least one series. There is no
// supervisor-to-program relation in the schema, so series ownership is
// the scope — never trust a client-supplied program claim.

export type LectureActor = { id: string; name: string; role: string }

export function isAdmin(actor: LectureActor): boolean {
  return actor.role === 'ADMIN'
}

export function canManageSeries(actor: LectureActor, series: { supervisorId: string }): boolean {
  return isAdmin(actor) || series.supervisorId === actor.id
}

// المحاضر الفعلي للقاء: محاضره الخاص إن عُيّن، وإلا مشرف السلسلة.
export function effectiveLecturerId(
  session: { lecturerId?: string | null },
  series: { supervisorId: string },
): string {
  return session.lecturerId || series.supervisorId
}

// إدارة لقاء بعينه تتبع محاضره الفعلي لا مالك السلسلة وحده: لقاء عُيّن له
// محاضر خاص يظهر عند محاضره فقط ويديره هو فقط.
export function canManageSession(
  actor: LectureActor,
  session: { lecturerId?: string | null },
  series: { supervisorId: string },
): boolean {
  return isAdmin(actor) || effectiveLecturerId(session, series) === actor.id
}

export async function canManageProgram(actor: LectureActor, programId: string): Promise<boolean> {
  if (isAdmin(actor)) return true
  const owned = await db.lectureSeries.findFirst({
    where: { programId, supervisorId: actor.id, cohortId: null },
    select: { id: true },
  })
  return Boolean(owned)
}

type RosterClient = Pick<typeof db, 'enrollment'>

// Preserve the official roster and its historical attendance semantics.
export function getProgramStudentIds(programId: string, cohortId?: string | null, client: RosterClient = db, onlyUserId?: string) {
  return studentIds('roster', programId, cohortId, client, onlyUserId)
}

export function getLectureRecipientIds(programId: string, cohortId?: string | null, client: RosterClient = db, onlyUserId?: string) {
  return studentIds('notification', programId, cohortId, client, onlyUserId)
}

async function studentIds(purpose: 'roster' | 'notification', programId: string, cohortId: string | null | undefined, client: RosterClient, onlyUserId?: string): Promise<string[]> {
  const enrollments = await client.enrollment.findMany({
    where: { programId, ...(onlyUserId === undefined ? {} : { userId: onlyUserId }), status: 'ACTIVE', user: { role: 'STUDENT', status: 'ACTIVE' }, ...(cohortId ? { cohortMemberships: { some: { releasedAt: null, cohortId, cohort: activatedCohortWhere(programId) } } } : {}) },
    include: { program: { select: studyPeriodFields } },
  })
  const seen = new Set<string>()
  for (const e of enrollments) if (!enrollmentArchiveMode(e) && (purpose === 'roster' || allowsLiveLectures(e))) seen.add(e.userId)
  return [...seen]
}

// One in-app notification (and one email when a subject is given) per
// actively enrolled student. Delivery failures never fail the management
// action itself; both channels are best-effort by design of their helpers.
export async function notifyProgramStudents(
  programId: string,
  input: { type: string; title: string; body: string; link?: string; emailSubject?: string },
  // قائمة صريحة اختيارية للمستلمين — عند تمريرها تُستخدم كما هي بدل كل
  // طلاب البرنامج (يستخدمها إنشاء السلسلة لقصر إشعار المشرف على طلابه).
  // كل المتصلين الحاليين يمرّرون وسيطين فقط، فسلوكهم بلا تغيير.
  studentIdsOverride?: string[],
): Promise<number> {
  const studentIds = studentIdsOverride ?? (await getLectureRecipientIds(programId))
  await Promise.all(studentIds.map((id) => notify(id, input.type, input.title, input.body, input.link)))
  if (input.emailSubject && studentIds.length) {
    const users = await db.user.findMany({
      where: { id: { in: studentIds } },
      select: { email: true },
    })
    await Promise.all(
      users.map((u: { email: string }) =>
        sendEmail({
          to: u.email,
          subject: input.emailSubject as string,
          event: input.type,
          html: `<p>${input.body}</p>`,
          text: input.body,
        }).catch(() => false),
      ),
    )
  }
  return studentIds.length
}

export async function auditLecture(
  actor: LectureActor,
  action: string,
  entity: string,
  entityId: string,
  details: Record<string, unknown>,
) {
  return audit(actor, action, entity, entityId, safeAuditDetails(details))
}

export function programLecturesEnabled(programId: string): boolean {
  return isLecturesEnabledForProgram(programId)
}
