import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusAdmissionIdWhere,campusEnrollmentIdWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'

const APPLICATION_LIMIT = 30
const APPEAL_LIMIT = 10
type AppealStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'UNKNOWN'
type InstallmentFact = Readonly<{
  programTitle: string
  status: AppealStatus
  requestedFirstCents: number | null
  approvedFirstCents: number | null
  currency: 'USD'
}>
export type CampusInstallmentRead =
  | { status: 'ok'; scope: 'account' | 'program'; requests: InstallmentFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

function cents(amount: number | null): number | null {
  if (amount === null || !Number.isFinite(amount) || amount < 0) return null
  const value = Math.round(amount * 100)
  return Number.isSafeInteger(value) ? value : null
}

function statusOf(status: string): AppealStatus {
  switch (status) {
    case 'PENDING': case 'APPROVED': case 'REJECTED': case 'CANCELLED': return status
    default: return 'UNKNOWN'
  }
}

/** Report saved decisions, not a decision recommendation, a payment, or new
 * installment eligibility. Each record must trace back to an admission owned
 * by the verified student. Any linked enrollment must also belong to them.
 */
export async function readCampusInstallmentFacts(programId?: string, boundScope?:CampusBoundScope): Promise<CampusInstallmentRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&!boundScope.admissionIds.length)return {status:'not_accessible'}
    const admissions = await db.admissionApplication.findMany({
      where: { ...studentAdmissionOwnershipWhere(user), ...campusAdmissionIdWhere(boundScope), ...(programId ? { programId } : {}) },
      select: { id: true, programId: true, program: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: APPLICATION_LIMIT + 1,
    })
    if (programId && !admissions.length) return { status: 'not_accessible' }
    const latest = admissions.slice(0, APPLICATION_LIMIT)
    const byAdmission = new Map(latest.map(row => [row.id, row]))
    const programIds = [...new Set(latest.flatMap(row => row.programId ? [row.programId] : []))]
    const enrollments = programIds.length ? await db.enrollment.findMany({
      where: { userId: user.id,...campusEnrollmentIdWhere(boundScope), programId: { in: programIds } },
      select: { id: true, programId: true },
    }) : []
    const enrollmentsByProgram=new Map<string,string[]>()
    for(const row of enrollments){const ids=enrollmentsByProgram.get(row.programId)??[];ids.push(row.id);enrollmentsByProgram.set(row.programId,ids)}
    const rows = latest.length ? await db.tuitionInstallmentAppeal.findMany({
      where: { AND: [
        { OR: [{ userId: user.id }, { userId: null }] },
        { OR: latest.map(row => {
          const enrollmentIds = row.programId ? enrollmentsByProgram.get(row.programId)??[] : []
          const enrollmentId=enrollmentIds.at(-1)
          return { admissionId: row.id, AND: [
            { OR: row.programId ? [{ programId: row.programId }, { programId: null }] : [{ programId: null }] },
            { OR: boundScope ? [{enrollmentId:{in:enrollmentIds}}, {enrollmentId:null}] : enrollmentId ? [{ enrollmentId }, { enrollmentId: null }] : [{ enrollmentId: null }] },
          ] }
        }) },
      ] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: APPEAL_LIMIT + 1,
      select: { admissionId: true, status: true, requestedInitialAmount: true, approvedInitialAmount: true },
    }) : []
    return {
      status: 'ok', scope: programId ? 'program' : 'account',
      truncated: admissions.length > APPLICATION_LIMIT || rows.length > APPEAL_LIMIT,
      requests: rows.slice(0, APPEAL_LIMIT).flatMap(row => {
        const admission = byAdmission.get(row.admissionId)
        if (!admission) return []
        const status = statusOf(row.status)
        return [{
          programTitle: admission.program, currency: 'USD' as const, status,
          requestedFirstCents: status !== 'UNKNOWN' ? cents(row.requestedInitialAmount) : null,
          approvedFirstCents: status === 'APPROVED' ? cents(row.approvedInitialAmount) : null,
        }]
      }),
    }
  } catch {
    return { status: 'unavailable' }
  }
}
