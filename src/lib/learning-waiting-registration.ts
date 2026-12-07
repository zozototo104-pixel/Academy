import type { Prisma, PrismaClient } from '@prisma/client'
import { tuitionPaidTotal, inferTotalTuition, TUITION_PAYMENT_SELECT } from '@/lib/tuition-installments'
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

// Refund claims remain linked to the original receipt after actual payout.
// Never change a historical Payment from PAID or count it as spendable again.
export async function withoutPaidRefundClaims<T extends { id?: string }>(tx: Prisma.TransactionClient, payments: readonly T[]): Promise<T[]> {
  const ids = payments.flatMap(row => row.id ? [row.id] : [])
  if (!ids.length) return [...payments]
  const claims = await tx.learningCohortRefundPaymentClaim.findMany({
    where: { paymentId: { in: ids }, refundRequest: { status: 'PAID' } },
    select: { paymentId: true },
  })
  const refunded = new Set(claims.map(row => row.paymentId))
  return payments.filter(row => !row.id || !refunded.has(row.id))
}

type Reservation = { admissionId: string; userId: string; programId: string }

// A pending settlement must not reuse the same program's reserved seat.
// Keep payment receipts unchanged: a refund request is not a payment reversal.
export async function cohortRefundBlockedUsers(tx: Prisma.TransactionClient, programId: string, userIds: string[]): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const rows = await tx.learningCohortRefundRequest.findMany({
    where: { programId, userId: { in: [...new Set(userIds)] }, status: { in: ['REQUESTED', 'APPROVED'] } },
    select: { userId: true },
  })
  return new Set(rows.map(row => row.userId))
}

export async function eligibleWaitingAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  const owners = new Map(reservations.filter(row => row.programId === programId).map(row => [row.admissionId, row.userId]))
  const ids = [...owners.keys()]
  const applications = ids.length ? await tx.admissionApplication.findMany({
    where: {
      id: { in: ids }, programId, approvedAt: { not: null }, status: 'AWAITING_TUITION',
      user: { role: 'STUDENT', status: 'ACTIVE', enrollments: { none: { programId } } },
    },
    select: { id: true, userId: true, supervisorId: true, supervisorAt: true, supervisionMode: true, thesisDeadline: true, email: true, fullName: true,
      payments: { select: TUITION_PAYMENT_SELECT }, programRef: { select: { price: true } } },
  }) : []
  const appeals = applications.length ? await tx.tuitionInstallmentAppeal.findMany({
    where: { admissionId: { in: applications.map(app => app.id) }, status: { in: ['PENDING', 'APPROVED'] } },
    distinct: ['admissionId'], orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { admissionId: true, status: true, approvedInitialAmount: true },
  }) : []
  const byAdmission = new Map(appeals.map(appeal => [appeal.admissionId, appeal]))
  const blocked = await cohortRefundBlockedUsers(tx, programId, [...owners.values()])
  const available = new Set((await withoutPaidRefundClaims(tx, applications.flatMap(app => app.payments))).map(row => row.id))
  const eligible = applications.filter(app => app.userId === owners.get(app.id) && app.userId !== null && !blocked.has(app.userId) &&
    waitingFinanceReady(app.payments.filter(row => available.has(row.id)), inferTotalTuition(app.payments, app.programRef?.price ?? 0), byAdmission.get(app.id) ?? null))
  return new Map(eligible.map(app => [app.id, app]))
}

export async function readWaitingEligibility(tx: Prisma.TransactionClient, admissionId: string, userId: string, programId: string) {
  const eligible = await eligibleWaitingAdmissions(tx, programId, [{ admissionId, userId, programId }])
  return eligible.get(admissionId) ?? null
}

// Existing enrollments and non-opted-in programs retain their settlement path.
// The original admission remains open until cohort activation. A retry of
// the paid invoice finds the same durable reservation and cannot start study.
export async function reserveDeferredAdmission(client: PrismaClient, admissionId:string, userId:string, programId:string):Promise<boolean>{
  const application = await client.admissionApplication.findUnique({
    where: { id: admissionId },
    select: { deferredStudyProgramId: true, learningWaitingRegistration: { select: { activatedAt: true } } },
  })
  if (application?.learningWaitingRegistration) return application.learningWaitingRegistration.activatedAt === null
  if (application?.deferredStudyProgramId !== programId) return false
  for(let attempt=0;attempt<3;attempt++){
    try{
      return await client.$transaction(async tx=>{
        const [admission] = await tx.$queryRaw<{ deferredStudyProgramId: string | null }[]>`
          SELECT "deferredStudyProgramId" FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE
        `
        const existing=await tx.learningWaitingRegistration.findUnique({where:{admissionId}})
        if(existing)return existing.activatedAt===null
        if(admission?.deferredStudyProgramId !== programId)return false
        if(await tx.enrollment.findUnique({where:{userId_programId:{userId,programId}},select:{id:true}}))return false
        const plan=await tx.programLearningPlan.findUnique({where:{programId},include:{program:{select:{titleAr:true}}}})
        // A previous consent is not an authorization to start ordinary study
        // if the queue was closed while the request was rejected or dormant.
        if(!plan?.deferredEnrollmentEnabled)throw new Error('DEFERRED_ADMISSION_PLAN_DISABLED')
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
