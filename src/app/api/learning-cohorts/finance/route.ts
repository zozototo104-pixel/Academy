import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { cohortSupervisorReadScope } from '@/lib/learning-cohort-supervision'
import { cohortRefundBlockedUsers, waitingFinanceReady, withoutPaidRefundClaims } from '@/lib/learning-waiting-registration'
import { inferTotalTuition } from '@/lib/tuition-installments'

// Select only the accounting fields required by the existing eligibility calculation.
// No proof, bank details, invoice numbers, contact data, waiver codes or provider records.
const financialFields = {id:true,purpose:true,status:true,amount:true,amountCents:true,waiverType:true,waiverStatus:true,waivedAmount:true,waivedAmountCents:true,originalAmount:true,originalAmountCents:true} as const
const admissionFields = {userId:true,programId:true,scholarshipFull:true,payments:{select:financialFields},programRef:{select:{price:true}}} as const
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
      let recordId=admissionId
      let memberUserId:string|null=null
      let direct:Awaited<ReturnType<typeof getDirectPayments>>=[]
      function getDirectPayments(id:string) {return tx.payment.findMany({where:{enrollmentId:id,purpose:{in:['APPLICATION_FEE','TUITION','TUITION_INSTALLMENT']}},select:financialFields})}
      if (enrollmentId) {
        const member=await tx.learningCohortMember.findFirst({where:{cohortId,enrollmentId,releasedAt:null,enrollment:{programId:cohort.programId}},select:{enrollment:{select:{userId:true}}}})
        if (!member) return null
        memberUserId=member.enrollment.userId
        recordId=(await tx.learningWaitingRegistration.findFirst({where:{cohortId,userId:memberUserId,programId:cohort.programId,activatedAt:{not:null}},select:{admissionId:true}}))?.admissionId??null
        if (!recordId) direct=await getDirectPayments(enrollmentId)
      }
      const waiting=recordId?await tx.learningWaitingRegistration.findFirst({where:{admissionId:recordId,cohortId,programId:cohort.programId,...(memberUserId?{userId:memberUserId,activatedAt:{not:null}}:{activatedAt:null,releasedAt:null})},select:{userId:true,admission:{select:admissionFields}}}):null
      if (recordId && (!waiting||waiting.admission.programId!==cohort.programId||waiting.admission.userId!==waiting.userId)) return null
      const invoices=waiting?.admission.payments??direct
      const availableInvoices=await withoutPaidRefundClaims(tx,invoices)
      // Match the existing eligibility calculation: latest open/approved appeal only.
      const [latest,active]=recordId?await Promise.all([
        tx.tuitionInstallmentAppeal.findFirst({where:{admissionId:recordId},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{status:true}}),
        tx.tuitionInstallmentAppeal.findFirst({where:{admissionId:recordId,status:{in:['PENDING','APPROVED']}},orderBy:[{createdAt:'desc'},{id:'desc'}],select:{status:true,approvedInitialAmount:true}}),
      ]):[null,null]
      // Direct enrollments do not necessarily share the deferred admissions rule. No guessed eligibility.
      const refundBlocked=waiting?(await cohortRefundBlockedUsers(tx,cohort.programId,[waiting.userId])).has(waiting.userId):false
      const eligible=waiting?(!refundBlocked&&waitingFinanceReady(availableInvoices,inferTotalTuition(invoices,waiting.admission.programRef?.price??0),active)?'ELIGIBLE':'NOT_ELIGIBLE'):'NOT_ASSESSED'
      const installment=latest?.status
      return {eligibility:eligible,applicationFee:feeState(availableInvoices.filter(p=>p.purpose==='APPLICATION_FEE')),tuition:feeState(availableInvoices.filter(p=>['TUITION','TUITION_INSTALLMENT'].includes(p.purpose))),grant:grantState(availableInvoices,waiting?.admission.scholarshipFull===true),installment:installment&&['PENDING','APPROVED','REJECTED','CANCELLED'].includes(installment)?installment:'NO_RECORD'}
    },{isolationLevel:'RepeatableRead'})
    return result?json({summary:result}):json({error:'لا يوجد تسجيل في نطاق التكليف'},404)
  } catch(e) {
    if (e instanceof Error && e.message==='UNAUTHORIZED') return json({error:'غير مصرح'},401)
    return json({error:'تعذرت قراءة الحالة المالية'},500)
  }
}
