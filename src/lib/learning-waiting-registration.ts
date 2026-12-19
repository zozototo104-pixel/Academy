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
import { isHumanLecturerAdmission, legacyStudyChoiceWhere, STUDENT_STUDY_MODES } from './study-mode-choice'
export { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims }

type Reservation = { admissionId: string; userId: string; programId: string }

const PRE_PLAN_HUMAN_STATUSES = ['AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION']

export function isPrePlanHumanWaitingStatus(status: string) {
  return PRE_PLAN_HUMAN_STATUSES.includes(status)
}

// The official student list and the Campus desk read the same owner-scoped
// applications; no waiting row is required while the human route is prepared.
export function readPrePlanHumanAdmissions(tx: Prisma.TransactionClient, userId: string) {
  return tx.admissionApplication.findMany({
    where: {
      userId,
      studyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER,
      status: { in: PRE_PLAN_HUMAN_STATUSES },
      programId: { not: null },
      learningWaitingRegistration: null,
    },
    select: {
      id: true,
      programId: true,
      program: true,
      status: true,
      studyModeChoice: true,
      programRef: {
        select: {
          titleAr: true,
          active: true,
          learningPlan: {
            select: {
              status: true,
              teachingMode: true,
              deferredEnrollmentEnabled: true,
              supervisor: { select: { role: true, status: true } },
            },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  })
}


// Shared by the student's list and the locked write. Preserve all accounting
// rows; eligibility is read-only and rejects already activation-ready credit.
export async function readLegacyStudyChoiceAdmissions(tx: Prisma.TransactionClient, userId: string, admissionId?: string) {
  const candidates = await tx.admissionApplication.findMany({
    where: { ...legacyStudyChoiceWhere(userId), ...(admissionId ? { id: admissionId } : {}) },
    select: { id: true, programId: true, program: true, status: true,
      payments: { select: TUITION_PAYMENT_SELECT },
      programRef: { select: { titleAr: true, price: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
  const eligible: { id: string; programId: string; programTitle: string }[] = []
  for (const app of candidates) {
    if (!app.programId || !app.programRef) continue
    const [enrollment, blocked, appeal] = await Promise.all([
      tx.enrollment.findUnique({ where: { userId_programId: { userId, programId: app.programId } }, select: { id: true } }),
      cohortRefundBlockedUsers(tx, app.programId, [userId]),
      tx.tuitionInstallmentAppeal.findFirst({ where: { admissionId: app.id, status: { in: ['PENDING', 'APPROVED'] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { status: true, approvedInitialAmount: true } }),
    ])
    if (enrollment || blocked.has(userId)) continue
    // A zero or fully covered first installment can already activate the
    // student even without a PAID tuition invoice. Never reopen that choice.
    const due = inferTotalTuition(app.payments, app.programRef.price ?? 0)
    if (app.status === 'AWAITING_TUITION' &&
        (due <= 0 || waitingFinanceReady(app.payments, due, appeal) ||
          (appeal?.status === 'APPROVED' && appeal.approvedInitialAmount !== null &&
            tuitionPaidTotal(app.payments) >= appeal.approvedInitialAmount))) continue
    eligible.push({ id: app.id, programId: app.programId, programTitle: app.programRef.titleAr || app.program })
  }
  return eligible
}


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
  const eligible = applications.filter(app => app.userId === owners.get(app.id) && app.userId !== null && !blocked.has(app.userId) &&
    waitingFinanceReady(projectWithoutPaidRefundClaims(app.payments, refundedIds), inferTotalTuition(app.payments, app.programRef?.price ?? 0), byAdmission.get(app.id) ?? null))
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
        await notifyLearningStaff(tx,plan.supervisorId,'طالب مؤهل بانتظار الدفعة','برنامج «'+plan.program.titleAr+'» — اكتملت متطلبات التسجيل المالية للطالب '+app.fullName+'.')
        if(!isAactTestEmail(app.email))await tx.notification.create({data:{userId,type:'ADMISSION',title:'تم تأكيد متطلبات تسجيلك المالية',body:'برنامج «'+plan.program.titleAr+'» — أنت بانتظار الدفعة، ولم تبدأ مدة الدراسة بعد.',link:'dashboard'}})
        return true
      },{isolationLevel:'Serializable'})
    }catch(e){
      if(!e||typeof e!=='object'||!('code' in e)||e.code!=='P2034'||attempt===2)throw e
    }
  }
  throw new Error('DEFERRED_ADMISSION_RETRY_EXHAUSTED')
}
