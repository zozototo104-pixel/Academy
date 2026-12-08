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
  const nonTuition=payments.filter(p=>p.purpose!=='TUITION'&&p.purpose!=='TUITION_INSTALLMENT')
  const covered=tuitionPaidTotal(tuition), due=inferTotalTuition(tuition,price)
  if (nonTuition.every(settled) && ((due>0&&covered>=due) || (due===0&&tuition.every(settled)))) return true
  return appeal?.status==='APPROVED'&&appeal.approvedInitialAmount!==null&&covered>=appeal.approvedInitialAmount
}

import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims } from './learning-cohort-refund-claims'
import { isHumanLecturerAdmission } from './study-mode-choice'
export { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims }

type Reservation = { admissionId: string; userId: string; programId: string }

async function filterFinanciallyEligibleByMode(
  tx: Prisma.TransactionClient,
  programId: string,
  reservations: Reservation[],
  studyModeWhere: Prisma.AdmissionApplicationWhereInput,
) {
  const owners = new Map(reservations.filter(row => row.programId === programId).map(row => [row.admissionId, row.userId]))
  const ids = [...owners.keys()]
  const applications = ids.length ? await tx.admissionApplication.findMany({
    where: {
      id: { in: ids }, programId, approvedAt: { not: null }, status: 'AWAITING_TUITION',
      ...studyModeWhere,
      user: { role: 'STUDENT', status: 'ACTIVE', enrollments: { none: { programId } } },
    },
    select: {
      id: true, userId: true, supervisorId: true, supervisorAt: true, supervisionMode: true,
      thesisDeadline: true, email: true, fullName: true, studyModeChoice: true, deferredStudyProgramId: true,
      scholarshipFull: true,
      payments: { select: TUITION_PAYMENT_SELECT }, programRef: { select: { price: true } },
    },
  }) : []
  const appeals = applications.length ? await tx.tuitionInstallmentAppeal.findMany({
    where: { admissionId: { in: applications.map(app => app.id) }, status: { in: ['PENDING', 'APPROVED'] } },
    distinct: ['admissionId'], orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { admissionId: true, status: true, approvedInitialAmount: true },
  }) : []
  const byAdmission = new Map(appeals.map(appeal => [appeal.admissionId, appeal]))
  const blocked = await cohortRefundBlockedUsers(tx, programId, [...owners.values()])
  const refundedIds = await paidRefundClaimPaymentIds(tx, applications.flatMap(app => app.payments))
  const eligible = applications.filter(app => {
    if (app.userId !== owners.get(app.id) || app.userId === null || blocked.has(app.userId)) return false
    const netPayments = projectWithoutPaidRefundClaims(app.payments, refundedIds)
    const feeSettled = netPayments.some(p => p.purpose === 'APPLICATION_FEE' && (p.status === 'PAID' || p.status === 'WAIVED'))
    if (app.scholarshipFull === true && feeSettled) return true
    return waitingFinanceReady(netPayments, inferTotalTuition(app.payments, app.programRef?.price ?? 0), byAdmission.get(app.id) ?? null)
  })
  return new Map(eligible.map(app => [app.id, app]))
}

export async function eligibleWaitingAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  return filterFinanciallyEligibleByMode(tx, programId, reservations, {
    OR: [{ studyModeChoice: null }, { studyModeChoice: 'HUMAN_LECTURER' }],
  })
}

// Separate financial-readiness evaluator strictly for AI self-study admissions
// (activation recovery after switch, Quality Center AI financial readiness, and
// student tracking parity). Never admits AI_SELF_STUDY into cohort waitlists or launch.
export async function eligibleAiSelfStudyAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  return filterFinanciallyEligibleByMode(tx, programId, reservations, {
    OR: [{ studyModeChoice: 'AI_SELF_STUDY' }, { studyModeChoice: null, deferredStudyProgramId: null }],
  })
}

export async function readWaitingEligibility(tx: Prisma.TransactionClient, admissionId: string, userId: string, programId: string) {
  const eligible = await eligibleWaitingAdmissions(tx, programId, [{ admissionId, userId, programId }])
  return eligible.get(admissionId) ?? null
}

// Existing enrollments and AI_SELF_STUDY choices retain their immediate settlement path.
// Explicit HUMAN_LECTURER admissions NEVER auto-activate an academic Enrollment on
// payment alone: if a qualifying ProgramLearningPlan exists, a durable
// LearningWaitingRegistration row is created; if the program has no plan yet (or plan is
// not ready), the admission stays safely in AWAITING_TUITION pre-plan waiting without
// creating a fake plan or losing payments.
export async function reserveDeferredAdmission(client: PrismaClient, admissionId:string, userId:string, programId:string):Promise<boolean>{
  const application = await client.admissionApplication.findUnique({
    where: { id: admissionId },
    select: {
      deferredStudyProgramId: true,
      studyModeChoice: true,
      learningWaitingRegistration: { select: { activatedAt: true, releasedAt: true } },
    },
  })
  if (application?.studyModeChoice === 'AI_SELF_STUDY') return false
  if (application?.learningWaitingRegistration) {
    if (application.learningWaitingRegistration.releasedAt !== null) return false
    return application.learningWaitingRegistration.activatedAt === null
  }
  if (!isHumanLecturerAdmission({ programId, deferredStudyProgramId: application?.deferredStudyProgramId, studyModeChoice: application?.studyModeChoice })) return false
  for(let attempt=0;attempt<3;attempt++){
    try{
      return await client.$transaction(async tx=>{
        const [admission] = await tx.$queryRaw<{ deferredStudyProgramId: string | null; studyModeChoice: string | null }[]>`
          SELECT "deferredStudyProgramId", "studyModeChoice" FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE
        `
        if (admission?.studyModeChoice === 'AI_SELF_STUDY') return false
        const existing=await tx.learningWaitingRegistration.findUnique({where:{admissionId}})
        if(existing)return existing.releasedAt===null&&existing.activatedAt===null
        const explicitHuman = admission?.studyModeChoice === 'HUMAN_LECTURER'
        if(!explicitHuman && admission?.deferredStudyProgramId !== programId)return false
        if(await tx.enrollment.findUnique({where:{userId_programId:{userId,programId}},select:{id:true}}))return false
        const plan=await tx.programLearningPlan.findUnique({where:{programId},include:{program:{select:{titleAr:true}}}})
        const app=await readWaitingEligibility(tx,admissionId,userId,programId)
        if(!app)throw new Error('DEFERRED_ADMISSION_NOT_FINANCIALLY_ELIGIBLE')
        if (explicitHuman && (!plan || plan.teachingMode === 'SELF_STUDY' || !plan.deferredEnrollmentEnabled)) {
          // Program is not yet prepared for human cohorts: hold the student safely in
          // pre-plan waiting without creating a fake ProgramLearningPlan or activating study.
          const logged = await tx.auditLog.findFirst({
            where: { entity: 'AdmissionApplication', entityId: admissionId, action: 'LEARNING_HUMAN_WAITING_PRE_PLAN' },
            select: { id: true },
          })
          if (!logged) {
            await tx.auditLog.create({
              data: {
                actorId: userId,
                actorName: app.fullName,
                action: 'LEARNING_HUMAN_WAITING_PRE_PLAN',
                entity: 'AdmissionApplication',
                entityId: admissionId,
                details: JSON.stringify({ programId, hasPlan: Boolean(plan), planStatus: plan?.status ?? null }),
              },
            })
          }
          return true
        }
        // Legacy pre-choice deferred consent still refuses when the queue is closed.
        if(!plan?.deferredEnrollmentEnabled)throw new Error('DEFERRED_ADMISSION_PLAN_DISABLED')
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
