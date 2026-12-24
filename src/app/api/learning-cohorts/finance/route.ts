import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { cohortSupervisorReadScope } from '@/lib/learning-cohort-supervision'
import { cohortRefundBlockedUsers, waitingFinanceReady, withoutPaidRefundClaims } from '@/lib/learning-waiting-registration'
import { readExplicitAdmissionLedger, TuitionCollectionOriginConflict } from '@/lib/tuition-admission-ledger'
import { CohortFinanceOriginError, findEnrollmentFinanceActivationOrigins, inferTotalTuition, linkedEnrollmentTuitionAdmissionIds } from '@/lib/tuition-installments'

// Select only the accounting fields required by the existing eligibility calculation.
// No proof, bank details, invoice numbers, contact data, waiver codes or provider records.
const financialFields = {id:true,purpose:true,status:true,amount:true,amountCents:true,waiverType:true,waiverStatus:true,waivedAmount:true,waivedAmountCents:true,originalAmount:true,originalAmountCents:true,admissionId:true,enrollmentId:true} as const
const admissionFields = {id:true,userId:true,programId:true,scholarshipFull:true,payments:{select:financialFields},programRef:{select:{price:true}},enrollment:{select:{id:true,admissionId:true,userId:true,programId:true,status:true,createdAt:true,academicStartedAt:true,studyMode:true,payments:{select:financialFields}}}} as const
type Invoice = {purpose:string;status:string;waiverStatus:string|null;waiverType:string|null}
function feeState(rows:Invoice[]) {
  if (!rows.length) return 'NO_RECORD'
  if (rows.every(p=>p.status==='WAIVED')) return 'WAIVED'
  if (rows.every(p=>p.status==='PAID'||p.status==='WAIVED')) return 'SETTLED'
  if (rows.some(p=>p.status==='PAID'||p.status==='WAIVED')) return 'PARTIAL'
  if (rows.every(p=>p.status==='UNPAID')) return 'UNPAID'
  return 'UNCONFIRMED'
}
function grantState(rows:Invoice[],full:boolean) {
  if (full || rows.some(p=>p.waiverStatus==='APPROVED'&&p.waiverType==='FULL_SCHOLARSHIP')) return 'FULL'
  if (rows.some(p=>p.waiverStatus==='APPROVED'&&p.waiverType==='PARTIAL_TUITION')) return 'PARTIAL'
  if (rows.some(p=>['FULL_SCHOLARSHIP','PARTIAL_TUITION'].includes(p.waiverType??'')&&['VERIFIED','REQUESTED'].includes(p.waiverStatus??''))) return 'PENDING'
  return 'NO_RECORD'
}
function json(body:unknown,status=200) {return NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})}

export async function GET(req:NextRequest) {
  try {
    const actor=await requireUser()
    if (!['ADMIN','SUPERVISOR'].includes(actor.role)) return json({error:'غير مصرح'},403)
    const params=req.nextUrl.searchParams
    const cohortId=params.get('cohortId'),enrollmentId=params.get('enrollmentId'),admissionId=params.get('admissionId')
    if (!cohortId||!!enrollmentId===!!admissionId||[cohortId,enrollmentId,admissionId].some(v=>v!==null&&(!v.trim()||v.length>100))) return json({error:'حدد دفعة وتسجيلًا واحدًا'},400)
    const result=await db.$transaction(async tx=>{
      const cohort=await tx.learningCohort.findFirst({where:{id:cohortId,...(actor.role==='SUPERVISOR'?{OR:[{plan:{supervisorId:actor.id,supervisor:{role:'SUPERVISOR',status:'ACTIVE'}}},cohortSupervisorReadScope(actor.id)]}:{})},select:{programId:true}})
      if (!cohort) return null
      const programId=cohort.programId
      let recordId=admissionId
      let personId:string|null=null
      let admission:Awaited<ReturnType<typeof getAdmission>>=null
      let direct:Awaited<ReturnType<typeof getDirectPayments>>=[]
      function getDirectPayments(id:string) {
        return tx.payment.findMany({
          where:{enrollmentId:id,purpose:{in:['APPLICATION_FEE','TUITION','TUITION_INSTALLMENT']}},
          select:{...financialFields,admissionId:true},
        })
      }
      function getAdmission(id:string,userId:string) {
        return tx.admissionApplication.findFirst({
          where:{id,userId,programId},
          select:{...admissionFields,payments:{select:financialFields,
            ...(enrollmentId?{where:{OR:[{enrollmentId},{enrollmentId:null}]}}:{})}},
        })
      }
      if (enrollmentId) {
        const member=await tx.learningCohortMember.findFirst({where:{cohortId,enrollmentId,releasedAt:null,enrollment:{programId}},select:{enrollment:{select:{userId:true,createdAt:true,academicStartedAt:true,admissionId:true,status:true,studyMode:true}}}})
        if (!member) return null
        personId=member.enrollment.userId
        const origins=await findEnrollmentFinanceActivationOrigins(tx,{userId:personId,programId,enrollmentId,admissionId:member.enrollment.admissionId,createdAt:member.enrollment.createdAt,academicStartedAt:member.enrollment.academicStartedAt,status:member.enrollment.status,studyMode:member.enrollment.studyMode})
        direct=await getDirectPayments(enrollmentId)
        if (linkedEnrollmentTuitionAdmissionIds(direct,origins).size>1) throw new CohortFinanceOriginError()
        recordId=origins[0]?.admissionId??null
        if (recordId) {
          admission=await getAdmission(recordId,personId)
          if (!admission) return null
        }
      } else if (recordId) {
        const waiting=await tx.learningWaitingRegistration.findFirst({where:{admissionId:recordId,cohortId,programId,activatedAt:null,releasedAt:null},select:{userId:true,admission:{select:admissionFields}}})
        if (!waiting||waiting.admission.programId!==programId||waiting.admission.userId!==waiting.userId) return null
        personId=waiting.userId
        admission=waiting.admission
        if (admission.enrollment) {
          const e=admission.enrollment
          const origins=await findEnrollmentFinanceActivationOrigins(tx,{userId:personId,programId,enrollmentId:e.id,admissionId:e.admissionId,createdAt:e.createdAt,academicStartedAt:e.academicStartedAt,status:e.status,studyMode:e.studyMode})
          if (origins.length!==1||origins[0].admissionId!==admission.id) throw new CohortFinanceOriginError()
        }
      }
      // The canonical reader verifies real legacy dual-link invoices before
      // using them. The already scoped enrollment-side rows are counted once,
      // and no receipt/identity details are returned to the supervisor.
      const ledger=admission ? await readExplicitAdmissionLedger(tx,admission.id) : null
      if(admission&&!ledger)throw new CohortFinanceOriginError()
      const scopedPayments=ledger?.payments??[]
      // A later installment may only link to the enrollment. Count each
      // invoice once, even when it is linked to both records.
      const invoices=[...new Map([...scopedPayments,...direct].map(row=>[row.id,row])).values()]
      const availableInvoices=await withoutPaidRefundClaims(tx,invoices)
      // Match the existing eligibility calculation: latest open/approved appeal only.
      const [latest,active]=recordId?await Promise.all([
        tx.tuitionInstallmentAppeal.findFirst({where:{admissionId:recordId},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{status:true}}),
        tx.tuitionInstallmentAppeal.findFirst({where:{admissionId:recordId,status:{in:['PENDING','APPROVED']}},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{status:true,approvedInitialAmount:true}}),
      ]):[null,null]
      // Direct enrollments do not necessarily share the deferred admissions rule. No guessed eligibility.
      const refundBlocked=admission&&personId?(await cohortRefundBlockedUsers(tx,programId,[personId])).has(personId):false
      const eligible=admission?(!refundBlocked&&waitingFinanceReady(availableInvoices,inferTotalTuition(invoices,admission.programRef?.price??0),active)?'ELIGIBLE':'NOT_ELIGIBLE'):'NOT_ASSESSED'
      const installment=latest?.status
      return {eligibility:eligible,applicationFee:feeState(availableInvoices.filter(p=>p.purpose==='APPLICATION_FEE')),tuition:feeState(availableInvoices.filter(p=>['TUITION','TUITION_INSTALLMENT'].includes(p.purpose))),grant:grantState(availableInvoices,admission?.scholarshipFull===true),installment:installment&&['PENDING','APPROVED','REJECTED','CANCELLED'].includes(installment)?installment:'NO_RECORD'}
    },{isolationLevel:'RepeatableRead'})
    return result?json({summary:result}):json({error:'لا يوجد تسجيل في نطاق التكليف'},404)
  } catch(e) {
    if (e instanceof CohortFinanceOriginError || e instanceof TuitionCollectionOriginConflict) return json({error:'تعذّر تأكيد مرجع الرسوم لهذا التسجيل'},409)
    if (e instanceof Error && e.message==='UNAUTHORIZED') return json({error:'غير مصرح'},401)
    return json({error:'تعذرت قراءة الحالة المالية'},500)
  }
}
