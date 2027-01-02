import type { Prisma, PrismaClient } from '@prisma/client'

export type StudentRefundHistoryRow = {
  id: string
  status: string
  dueCents: number
  currency: string
  dueBy: string | null
  createdAt: string
  updatedAt: string
  programName: string | null
  admissionReference: string | null
}
export type StudentRefundHistory = {
  ownerId: string
  rows: StudentRefundHistoryRow[]
  truncated: boolean
  unavailable: boolean
}

type OwnedAdmission = { id: string; programId: string | null; reference: string; enrollment: {id:string;userId:string;programId:string}|null }
type RefundReader = Pick<PrismaClient, 'enrollment' | 'learningCohortRefundRequest' | 'program'>
const limit = 50

export function unavailableStudentRefundHistory(ownerId: string): StudentRefundHistory {
  return { ownerId, rows: [], truncated: false, unavailable: true }
}

/** Read the request itself, not its current claims (rejection releases claims).
 * The caller supplies admissions already proven to belong to the verified
 * student. A historical enrollment without an admission FK can establish
 * its own identity, never another account or an inferred plan.
 */
export async function readStudentRefundHistory(
  client: RefundReader, ownerId: string, ownAdmissions: OwnedAdmission[], plan: string | null,
): Promise<StudentRefundHistory> {
  const admissions = ownAdmissions.filter(a => a.programId && (!plan || a.id === plan) && (a.enrollment===null || (a.enrollment?.userId===ownerId && a.enrollment.programId===a.programId)))
  const byAdmission = new Map(admissions.map(a => [a.id, a]))
  const enrollments = await client.enrollment.findMany({
    where: { userId: ownerId, ...(plan ? { OR: [{ admissionId: plan }, { admissionId: null }] } : {}) },
    select: { id: true, programId: true, admissionId: true },
  })
  const scope: Prisma.LearningCohortRefundRequestWhereInput[] = []
  const addScope=(programId:string,identity:Prisma.LearningCohortRefundRequestWhereInput)=>scope.push({
    programId, AND:[identity,{OR:[{cohortId:null},{cohort:{is:{programId}}}]}],
  })
  for (const admission of admissions) {
    addScope(admission.programId!,{ admissionId: admission.id, enrollmentId: null })
  }
  for (const enrollment of enrollments) {
    const linked = enrollment.admissionId ? byAdmission.get(enrollment.admissionId) : undefined
    // An existing non-null but unowned/conflicting FK is not a legacy null.
    if (enrollment.admissionId && (linked?.programId !== enrollment.programId || linked.enrollment?.id !== enrollment.id)) continue
    if (!plan || enrollment.admissionId === plan) {
      addScope(enrollment.programId,{ enrollmentId: enrollment.id, admissionId: null })
    }
    if (linked) {
      addScope(enrollment.programId,{ enrollmentId: enrollment.id, admissionId: linked.id })
    } else if (!enrollment.admissionId) {
      // The saved refund row must explicitly name both identities. A null
      // legacy FK does not allow guessing an admission for enrollment-only rows.
      const explicitAdmissions = admissions.filter(a => a.programId === enrollment.programId && a.enrollment===null).map(a => a.id)
      if (explicitAdmissions.length) addScope(enrollment.programId,{
        enrollmentId: enrollment.id, admissionId: { in: explicitAdmissions },
      })
    }
  }
  if (!scope.length) return { ownerId, rows: [], truncated: false, unavailable: false }
  const entries = await client.learningCohortRefundRequest.findMany({
    where: { userId: ownerId, OR: scope },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1,
    select: { id: true, programId: true, admissionId: true, status: true, dueCents: true, currency: true, dueBy: true, createdAt: true, updatedAt: true },
  })
  const visible = entries.slice(0, limit)
  const titles = new Map((await client.program.findMany({
    where: { id: { in: [...new Set(visible.map(r => r.programId))] } }, select: { id: true, titleAr: true },
  })).map(p => [p.id, p.titleAr]))
  return { ownerId, truncated: entries.length > limit, unavailable: false, rows: visible.map(r => ({
    id: r.id, status: r.status, dueCents: r.dueCents, currency: r.currency,
    dueBy: r.dueBy?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    programName: titles.get(r.programId) ?? null,
    admissionReference: r.admissionId ? byAdmission.get(r.admissionId)?.reference ?? null : null,
  })) }
}
