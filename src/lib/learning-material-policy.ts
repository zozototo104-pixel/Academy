import type { Prisma } from '@prisma/client'
import { STUDY_READ_ENROLLMENT_STATUSES } from './enrollment-status'
import type { PlanActor } from './learning-plan-policy'
export type MaterialStatus = 'EXPECTED' | 'RECEIVED' | 'CONFIRMED'
export type MaterialAction = 'receive' | 'confirm' | 'reopen' | 'reschedule' | 'release' | 'withdraw'
export function canManageMaterial(actor: PlanActor, supervisorId: string, status: MaterialStatus, action: MaterialAction) {
  if (actor.role !== 'ADMIN' && !(actor.role === 'SUPERVISOR' && actor.id === supervisorId)) return false
  if (action === 'release' || action === 'withdraw') return actor.role === 'ADMIN' && status === 'CONFIRMED'
  if (action === 'receive' || action === 'reschedule') return status === 'EXPECTED'
  return actor.role === 'ADMIN' && (action === 'confirm' ? status === 'RECEIVED' : status !== 'EXPECTED')
}
export function materialBookMatches(book: {programId:string;semester:number|null}, programId:string, semester:number) {
  return book.programId === programId && (book.semester === null || book.semester === semester)
}
export function materialOverdue(status: MaterialStatus, sourcePresent: boolean, dueAt: Date, now = new Date()) {
  return dueAt <= now && (status === 'EXPECTED' || !sourcePresent)
}

// Snapshot both sides when an ordinary program starts releasing books by cohort.
// A subsequent upload or cohort enrollment does not acquire these rights.
export async function preserveLegacyStudyBooks(tx: Prisma.TransactionClient, programId: string) {
  await tx.book.updateMany({ where: { programId, availableToLegacyStudents: false }, data: { availableToLegacyStudents: true } })
  await tx.enrollment.updateMany({ where: { programId, legacyBookAccess: false }, data: { legacyBookAccess: true } })
}

export const legacyBookProgram: Prisma.ProgramWhereInput = {
  OR: [{ learningPlan: null }, { learningPlan: { progressiveMaterialsEnabled: false } }],
}

// Public catalogue/AI callers may see the public description and registration
// terms, but not the unreleased curriculum of a deferred or progressive plan.
export const publicCurriculumProgram: Prisma.ProgramWhereInput = {
  OR: [{ learningPlan: null }, { learningPlan: { deferredEnrollmentEnabled: false, progressiveMaterialsEnabled: false } }],
}
export function hasRestrictedCurriculum(plan?: { deferredEnrollmentEnabled?: boolean; progressiveMaterialsEnabled?: boolean } | null): boolean {
  return Boolean(plan?.deferredEnrollmentEnabled || plan?.progressiveMaterialsEnabled)
}


// Unit content inherits the same explicit book entitlement as the catalogue
// and AI supervisor. No-source units in a progressive curriculum have no
// proven audience. Ordinary programmes retain their previous behaviour.
export async function canReadStudyUnitSource(
  client: Pick<Prisma.TransactionClient, 'book'>,
  userId: string,
  unit: { programId: string; sourceBookId?: string | null },
  plan?: { progressiveMaterialsEnabled?: boolean } | null,
): Promise<boolean> {
  if (!plan?.progressiveMaterialsEnabled) return true
  if (!unit.sourceBookId) return false
  return Boolean(await client.book.findFirst({
    where: { id: unit.sourceBookId, programId: unit.programId, AND: [visibleStudyBooks(userId)] },
    select: { id: true },
  }))
}


// Public catalog callers have no study entitlement. The audience check stays
// in the book query so changing a release also changes direct-link access.
export function visibleStudyBooks(userId?: string): Prisma.BookWhereInput {
  const legacy = { program: legacyBookProgram }
  if (!userId) return legacy
  const member = {
    releasedAt: null,
    enrollment: { userId, status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] } },
  }
  const activeCohort = { activatedAt: { not: null }, status: { not: 'CANCELLED' as const }, members: { some: member } }
  const previouslyAvailable = {
    availableToLegacyStudents: true,
    program: { enrollments: { some: { userId, legacyBookAccess: true, status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] } } } },
  }
  // An activated AI_SELF_STUDY enrollment on a shared progressive program accesses
  // ONLY books explicitly authorized for traditional/legacy self-study
  // (`availableToLegacyStudents: true`), never newly uploaded or unlinked cohort drafts.
  const aiSelfStudyBook = {
    availableToLegacyStudents: true,
    program: { enrollments: { some: { userId, studyMode: 'AI_SELF_STUDY', status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] } } } },
  }
  return { OR: [legacy, previouslyAvailable, aiSelfStudyBook, {
    learningMilestones: { some: {
      status: 'CONFIRMED', releasedAt: { not: null },
      // A release is an independent administrative decision. Reopening a
      // plan for a future revision must not withdraw material from active students.
      plan: { progressiveMaterialsEnabled: true },
      OR: [
        { releaseCohortId: null, plan: { cohorts: { some: activeCohort } } },
        { releaseCohort: activeCohort },
      ],
    } },
  }] }
}
