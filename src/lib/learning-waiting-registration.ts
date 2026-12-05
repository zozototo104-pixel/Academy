import type { Prisma, PrismaClient } from '@prisma/client'
import { tuitionPaidTotal, inferTotalTuition } from '@/lib/tuition-installments'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { isAactTestEmail } from '@/lib/prod-safety'

type FinancialRow = Parameters<typeof tuitionPaidTotal>[0][number]
export function waitingFinanceReady(payments: FinancialRow[], price: number, appeal: {status:string;approvedInitialAmount:number|null}|null) {
  const settled = (p:FinancialRow)=>p.status==='PAID'||p.status==='WAIVED'
  if (!payments.some(p=>p.purpose==='APPLICATION_FEE'&&settled(p))) return false
  const tuition=payments.filter(p=>p.purpose==='TUITION'||p.purpose==='TUITION_INSTALLMENT')
  if (!tuition.length) return false
  const covered=tuitionPaidTotal(tuition), due=inferTotalTuition(tuition,price)
  if (payments.every(settled) && (covered>=due || (due===0&&tuition.every(settled)))) return true
  return appeal?.status==='APPROVED'&&appeal.approvedInitialAmount!==null&&covered>=appeal.approvedInitialAmount
}

export async function readWaitingEligibility(tx: Prisma.TransactionClient, admissionId:string, userId:string, programId:string) {
  const app=await tx.admissionApplication.findUnique({where:{id:admissionId},include:{payments:true,user:{select:{role:true,status:true}},programRef:{select:{price:true}}}})
  if (!app||app.userId!==userId||app.programId!==programId||!app.approvedAt||!['AWAITING_TUITION'].includes(app.status)||app.user?.role!=='STUDENT'||app.user.status!=='ACTIVE') return null
  if(await tx.enrollment.findUnique({where:{userId_programId:{userId,programId}},select:{id:true}}))return null
  const appeal=await tx.tuitionInstallmentAppeal.findFirst({where:{admissionId,status:{in:['PENDING','APPROVED']}},orderBy:{createdAt:'desc'},select:{status:true,approvedInitialAmount:true}})
  if(!waitingFinanceReady(app.payments,app.programRef?.price??0,appeal))return null
  return app
}

// Existing enrollments and non-opted-in programs retain their settlement path.
// The original admission remains open until cohort activation. A retry of
// the paid invoice finds the same durable reservation and cannot start study.
export async function reserveDeferredAdmission(client: PrismaClient, admissionId:string, userId:string, programId:string):Promise<boolean>{
  const program=await client.program.findUnique({where:{id:programId},select:{learningPlan:{select:{deferredEnrollmentEnabled:true}}}})
  if(!program?.learningPlan?.deferredEnrollmentEnabled)return false
  for(let attempt=0;attempt<3;attempt++){
    try{
      return await client.$transaction(async tx=>{
        await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE`
        const existing=await tx.learningWaitingRegistration.findUnique({where:{admissionId}})
        if(existing)return existing.activatedAt===null
        const plan=await tx.programLearningPlan.findUnique({where:{programId},include:{program:{select:{titleAr:true}}}})
        if(!plan?.deferredEnrollmentEnabled)return false
        if(await tx.enrollment.findUnique({where:{userId_programId:{userId,programId}},select:{id:true}}))return false
        const app=await readWaitingEligibility(tx,admissionId,userId,programId)
        if(!app)throw new Error('DEFERRED_ADMISSION_NOT_FINANCIALLY_ELIGIBLE')
        const row=await tx.learningWaitingRegistration.create({data:{admissionId,userId,programId}})
        await tx.auditLog.create({data:{actorId:userId,actorName:app.fullName,action:'LEARNING_WAITING_REGISTERED',entity:'AdmissionApplication',entityId:admissionId,details:JSON.stringify({programId,reservedAt:row.reservedAt})}})
        await notifyLearningStaff(tx,plan.supervisorId,'طالب مؤهل بانتظار الدفعة','برنامج «'+plan.program.titleAr+'» — اكتملت متطلبات التسجيل المالية لطالب جديد.')
        if(!isAactTestEmail(app.email))await tx.notification.create({data:{userId,type:'ADMISSION',title:'تم تأكيد متطلبات تسجيلك المالية',body:'برنامج «'+plan.program.titleAr+'» — أنت بانتظار الدفعة، ولم تبدأ مدة الدراسة بعد.',link:'dashboard'}})
        return true
      },{isolationLevel:'Serializable'})
    }catch(e){
      if(!e||typeof e!=='object'||!('code' in e)||e.code!=='P2034'||attempt===2)throw e
    }
  }
  throw new Error('DEFERRED_ADMISSION_RETRY_EXHAUSTED')
}
