import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusAdmissionIdWhere,campusBoundPaymentOwnerWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { excludeTrainerPayments } from '@/lib/trainer-portal-scope'
import { scholarshipOrganizationEnabled } from '@/lib/scholarship-waitlist'

const LIMIT = 10
const APPLICATION_LIMIT = 30
const visibleWaiverStatuses = ['REQUESTED', 'VERIFIED', 'APPROVED', 'PROGRAM_APPLIED', 'REJECTED', 'CANCELLED'] as const
const knownWaitlistStatuses = ['WAITING', 'NOTIFIED', 'FULFILLED', 'LEFT'] as const
type WaiverStatus = typeof visibleWaiverStatuses[number]
export type ScholarshipCoverage =
  | {state:'verified'; programTitle:string; fullProgramGrant:boolean; remainingTuition:number|null; invoiceCredits:readonly {purpose:string; originalCents:number; waivedCents:number; invoiceChargeCents:number; currency:string; paymentStatus:string}[]}
  | {state:'selection_required'|'no_record'|'unavailable'}
type WaitlistStatus = typeof knownWaitlistStatuses[number]
export type CampusScholarshipRead =
  | { status: 'ok'; scope: 'account' | 'program'; truncated: boolean
      waivers: { programTitle: string; purpose: string; status: WaiverStatus }[]
      coverage?: ScholarshipCoverage
      waitlist: { state: 'disabled' } | { state: 'verified'; entries: { programTitle: string; title: string; status: WaitlistStatus }[] } }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/** Student scholarship records, separate from public campaign availability.
 * No waiver code, enrollment activation, approval, or seat is inferred.
 * Coverage, when requested, reads the same approved admission and ledger;
 * never infer a future term or another programme from a partial waiver.
 */
export async function readCampusScholarshipFacts(programId?: string, includeCoverage = false, boundScope?:CampusBoundScope): Promise<CampusScholarshipRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&!boundScope.admissionIds.length)return {status:'not_accessible'}
    const admissions = await db.admissionApplication.findMany({
      where: { ...studentAdmissionOwnershipWhere(user), ...campusAdmissionIdWhere(boundScope), ...(programId ? { programId } : {}) },
      select: { id: true, programId: true, program: true, ...(includeCoverage ? {scholarshipFull:true} : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: APPLICATION_LIMIT + 1,
    })
    if (programId && !admissions.length) return { status: 'not_accessible' }
    const included = admissions.slice(0, APPLICATION_LIMIT)
    const byAdmission = new Map(included.map(row => [row.id, row]))
    const waitlistEnabled = scholarshipOrganizationEnabled()
    const now = new Date()
    const criteria = included.flatMap(row => row.programId ? [{
      admissionId: row.id, programId: row.programId,
      definition: { is: { programs: { some: { programId: row.programId } } } },
    }] : [])
    const [invoices, waitlistRows] = await Promise.all([
      included.length ? db.payment.findMany({
        where: {
          admissionId: { in: included.map(row => row.id) },
          purpose: { in: ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'] },
          waiverStatus: { in: [...visibleWaiverStatuses] },
          AND: [
            studentPaymentOwnershipWhere(user), excludeTrainerPayments, ...(boundScope?[campusBoundPaymentOwnerWhere(boundScope,user,programId)]:[]),
            { OR: [{ userId: null }, { userId: user.id }] },
            { OR: [{ enrollmentId: null }, { enrollment: { is: { userId: user.id, ...(programId ? { programId } : {}) } } }] },
            { NOT: { refundClaim: { is: { refundRequest: { is: { status: 'PAID' } } } } } },
          ],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
        select: { admissionId: true, purpose: true, waiverStatus: true, enrollment: { select: { programId: true } },
          ...(includeCoverage ? {originalAmountCents:true,waivedAmountCents:true,amountCents:true,currency:true,status:true} : {}) },
      }) : [],
      waitlistEnabled && criteria.length ? db.scholarshipWaitlistEntry.findMany({
        where: {
          userId: user.id, OR: criteria, status: { in: [...knownWaitlistStatuses] },
          definition: { is: {
            active: true, scope: 'PROGRAM', accreditationTypes: { isEmpty: true },
            AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
              { OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
          } },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
        select: { admissionId: true, status: true, definition: { select: { title: true } } },
      }) : [],
    ])
    const waivers = invoices.slice(0, LIMIT).flatMap(invoice => {
      const app = invoice.admissionId ? byAdmission.get(invoice.admissionId) : undefined
      if (!app || (invoice.enrollment && invoice.enrollment.programId !== app.programId)) return []
      const status = visibleWaiverStatuses.find(value => value === invoice.waiverStatus)
      return status ? [{ programTitle: app.program, purpose: invoice.purpose, status }] : []
    })
    const entries = waitlistRows.slice(0, LIMIT).flatMap(row => {
      const app = row.admissionId ? byAdmission.get(row.admissionId) : undefined
      const status = knownWaitlistStatuses.find(value => value === row.status)
      return app && status ? [{ programTitle: app.program, title: row.definition.title, status }] : []
    })
    let coverage: ScholarshipCoverage | undefined
    if (includeCoverage) {
      const programIds = [...new Set(included.map(app=>app.programId).filter((id): id is string=>!!id))]
      const selectedId = programId ?? (programIds.length===1 && admissions.length<=APPLICATION_LIMIT ? programIds[0] : undefined)
      if (!programIds.length && !admissions.length) coverage={state:'no_record'}
      else if (!selectedId || !programIds.includes(selectedId)) coverage={state:'selection_required'}
      else {
        try {
          // Reuse the platform's balance, not a parallel tuition formula.
          const {getStudentTuitionPlan}=await import('@/lib/tuition-installments')
          const plan=await getStudentTuitionPlan(user.id,selectedId,boundScope?{scope:boundScope,email:user.email.trim().toLowerCase()}:undefined)
          const owner=plan ? byAdmission.get(plan.admissionId) : undefined
          if (!owner || owner.programId!==selectedId || typeof owner.scholarshipFull!=='boolean') coverage={state:'unavailable'}
          else {
            const invoiceCredits=invoices.filter(invoice=>invoice.admissionId===owner.id &&
                (!invoice.enrollment || invoice.enrollment.programId===selectedId) &&
                ['APPROVED','PROGRAM_APPLIED'].includes(invoice.waiverStatus ?? ''))
              .flatMap(invoice=>{
                const {originalAmountCents:original,waivedAmountCents:waived,amountCents:charge,currency,status}=invoice
                if (typeof original!=='number'||typeof waived!=='number'||typeof charge!=='number'||
                    !Number.isSafeInteger(original)||!Number.isSafeInteger(waived)||!Number.isSafeInteger(charge)||
                    original<=0||waived<=0||charge<0||waived+charge!==original||typeof currency!=='string'||
                    !/^[A-Z]{3}$/.test(currency)||!status) return []
                return [{purpose:invoice.purpose,originalCents:original,waivedCents:waived,invoiceChargeCents:charge,currency,paymentStatus:status}]
              })
            const remaining = plan!.remainingTuition
            coverage={state:'verified',programTitle:owner.program,fullProgramGrant:owner.scholarshipFull,
              remainingTuition:Number.isFinite(remaining)&&remaining>=0?remaining:null,invoiceCredits}
          }
        } catch { coverage={state:'unavailable'} }
      }
    }
    return {
      status: 'ok', scope: programId ? 'program' : 'account', waivers,
      ...(coverage ? {coverage} : {}),
      waitlist: waitlistEnabled ? { state: 'verified', entries } : { state: 'disabled' },
      truncated: admissions.length > APPLICATION_LIMIT || invoices.length > LIMIT || waitlistRows.length > LIMIT,
    }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusScholarshipFacts(
  snapshot: string,
  programId?: string,
  includeCoverage = false,
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusScholarshipFacts(programId, includeCoverage, boundScope)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  const current = JSON.stringify({
    waivers: fresh.waivers,
    coverage: fresh.coverage ?? null,
    waitlist: fresh.waitlist,
  })
  return current === snapshot ? 'ok' : 'changed'
}
