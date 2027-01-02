import type { Prisma, PrismaClient } from '@prisma/client'
import { tuitionPaidTotal, inferTotalTuition, TUITION_PAYMENT_SELECT } from '@/lib/tuition-installments'
import { admissionPaymentSettled } from '@/lib/tuition-ledger'
import { LINKED_ADMISSION_PAYMENT_SELECT, mergeExplicitAdmissionPayments, TuitionCollectionOriginConflict } from '@/lib/tuition-admission-ledger'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { isAactTestEmail } from '@/lib/prod-safety'

type FinancialRow = Parameters<typeof tuitionPaidTotal>[0][number]
export function waitingFinanceReady(payments: FinancialRow[], price: number, appeal: {status:string;approvedInitialAmount:number|null}|null) {
  const settled = admissionPaymentSettled
  if (!payments.some(p=>p.purpose==='APPLICATION_FEE'&&settled(p))) return false
  const tuition=payments.filter(p=>p.purpose==='TUITION'||p.purpose==='TUITION_INSTALLMENT')
  if (!tuition.length) return false
  const nonTuition=payments.filter(p=>p.purpose!=='TUITION'&&p.purpose!=='TUITION_INSTALLMENT')
  const covered=tuitionPaidTotal(tuition), due=inferTotalTuition(tuition,price)
  if (nonTuition.every(settled) && ((due>0&&covered>=due) || (due===0&&tuition.every(settled)))) return true
  return appeal?.status==='APPROVED'&&appeal.approvedInitialAmount!==null&&covered>=appeal.approvedInitialAmount
}

import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims } from './learning-cohort-refund-claims'
import { isHumanLecturerAdmission, legacyStudyChoiceWhere, shouldHoldUnchosenAdmissionForHumanPolicy, STUDENT_STUDY_MODES } from './study-mode-choice'
import { WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'
import { isLockNotAvailable } from './human-waiting-recovery'
export { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims }

type Reservation = { admissionId: string; userId: string; programId: string }

const PRE_PLAN_HUMAN_STATUSES = ['AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION']

export function isPrePlanHumanWaitingStatus(status: string) {
  return PRE_PLAN_HUMAN_STATUSES.includes(status)
}

/** Projection equivalent to the pre-plan listing predicate, for a row
 * already read through the current verified owner's official admission scope. */
export function isPrePlanHumanWaitingAdmission(app:{programId:string|null;studyModeChoice:string|null;status:string;learningWaitingRegistration:unknown}) {
  return !!app.programId&&app.studyModeChoice===STUDENT_STUDY_MODES.HUMAN_LECTURER&&isPrePlanHumanWaitingStatus(app.status)&&app.learningWaitingRegistration===null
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


function legacyChoiceActivationReady(app:{status:string;payments:FinancialRow[];programRef:{price:number|null}}, appeal:{status:string;approvedInitialAmount:number|null}|null) {
  const due=inferTotalTuition(app.payments,app.programRef.price??0)
  return app.status==='AWAITING_TUITION'&&(due<=0 || waitingFinanceReady(app.payments,due,appeal) ||
    (appeal?.status==='APPROVED' && appeal.approvedInitialAmount!==null && tuitionPaidTotal(app.payments)>=appeal.approvedInitialAmount))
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
    if (legacyChoiceActivationReady({...app,programRef:app.programRef},appeal)) continue
    eligible.push({ id: app.id, programId: app.programId, programTitle: app.programRef.titleAr || app.program })
  }
  return eligible
}

// Informational sibling for the student read surface only. A blocked
// application is never returned by the write-time eligible-choice reader.
export async function readBlockedLegacyStudyChoiceAdmissions(
  tx:Prisma.TransactionClient,userId:string,blockedPrograms:ReadonlySet<string>,enrolledPrograms:ReadonlySet<string>,
) {
  if(!blockedPrograms.size)return []
  const candidates=await tx.admissionApplication.findMany({
    where:{...legacyStudyChoiceWhere(userId),programId:{in:[...blockedPrograms]}},
    select:{id:true,programId:true,program:true,status:true,payments:{select:TUITION_PAYMENT_SELECT},programRef:{select:{titleAr:true,price:true}}},
    orderBy:{createdAt:'desc'},
  })
  const possible=candidates.filter(app=>app.programId&&app.programRef&&!enrolledPrograms.has(app.programId))
  const appeals=possible.length?await tx.tuitionInstallmentAppeal.findMany({
    where:{admissionId:{in:possible.map(a=>a.id)},status:{in:['PENDING','APPROVED']}},
    distinct:['admissionId'],orderBy:[{createdAt:'desc'},{id:'desc'}],
    select:{admissionId:true,status:true,approvedInitialAmount:true},
  }):[]
  const byAdmission=new Map(appeals.map(a=>[a.admissionId,a]))
  return possible.flatMap(app=>app.programId&&app.programRef&&!legacyChoiceActivationReady({...app,programRef:app.programRef},byAdmission.get(app.id)??null)
    ?[{id:app.id,programId:app.programId,programTitle:app.programRef.titleAr||app.program}]:[])
}


async function filterFinanciallyEligibleByMode(
  tx: Prisma.TransactionClient,
  programId: string,
  reservations: Reservation[],
  studyModeWhere: Prisma.AdmissionApplicationWhereInput,
  documentedRowForNull = false,
) {
  const owners = new Map(reservations.filter(row => row.programId === programId).map(row => [row.admissionId, row.userId]))
  const ids = [...owners.keys()]
  const applications = ids.length ? await tx.admissionApplication.findMany({
    where: {
      id: { in: ids }, programId, approvedAt: { not: null }, status: 'AWAITING_TUITION',
      ...studyModeWhere,
      // A WAITING_HUMAN_COHORT enrollment is the same row returned to waiting
      // after a wrongful activation; it must not disqualify the student.
      user: { role: 'STUDENT', status: 'ACTIVE', enrollments: { none: { programId, status: { not: WAITING_HUMAN_ENROLLMENT_STATUS } } } },
    },
    select: {
      ...LINKED_ADMISSION_PAYMENT_SELECT,
      supervisorId: true, supervisorAt: true, supervisionMode: true,
      thesisDeadline: true, approvedAt: true, email: true, fullName: true, studyModeChoice: true, deferredStudyProgramId: true,
      learningWaitingRegistration: { select: { userId: true, programId: true, releasedAt: true, activatedAt: true } },
    },
  }) : []
  const appeals = applications.length ? await tx.tuitionInstallmentAppeal.findMany({
    where: { admissionId: { in: applications.map(app => app.id) }, status: { in: ['PENDING', 'APPROVED'] } },
    distinct: ['admissionId'], orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { admissionId: true, status: true, approvedInitialAmount: true },
  }) : []
  const byAdmission = new Map(appeals.map(appeal => [appeal.admissionId, appeal]))
  const blocked = await cohortRefundBlockedUsers(tx, programId, [...owners.values()])
  // Normalize once, under the same scoped query/transaction. A contradictory
  // FK never earns a seat, and payments appearing in both paths count once.
  const normalized = applications.flatMap(app => {
    try { return [{ ...app, payments: mergeExplicitAdmissionPayments(app) }] }
    catch (error) { if (error instanceof TuitionCollectionOriginConflict) return []; throw error }
  })
  const refundedIds = await paidRefundClaimPaymentIds(tx, normalized.flatMap(app => app.payments))
  const eligible = normalized.filter(app => app.userId === owners.get(app.id) && app.userId !== null && !blocked.has(app.userId) &&
    // seq2192/2196: a null choice counts as legacy waiting ONLY with a
    // documented prior waiting row for this exact admission/user/program,
    // unreleased and unactivated. Absence of choice alone never opens a
    // new reservation (clarification/AI tracks pass documentedRowForNull=false).
    (!documentedRowForNull || app.studyModeChoice !== null || app.deferredStudyProgramId === programId ||
      (app.learningWaitingRegistration?.userId === app.userId &&
       app.learningWaitingRegistration?.programId === programId &&
       app.learningWaitingRegistration?.releasedAt === null &&
       app.learningWaitingRegistration?.activatedAt === null)) &&
    waitingFinanceReady(projectWithoutPaidRefundClaims(app.payments, refundedIds), inferTotalTuition(app.payments, app.programRef?.price ?? 0), byAdmission.get(app.id) ?? null))
  return new Map(eligible.map(app => [app.id, app]))
}

export async function eligibleWaitingAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  // Human waitlist only: explicit human choice, or legacy deferred consent
  // recorded against this exact program. An empty choice is clarification,
  // never a seat.
  return filterFinanciallyEligibleByMode(tx, programId, reservations, {
    OR: [
      { studyModeChoice: 'HUMAN_LECTURER' },
      { studyModeChoice: null, deferredStudyProgramId: programId },
      // Documented legacy row: preserved even if choice/deferred were lost.
      { studyModeChoice: null, learningWaitingRegistration: { is: { programId, releasedAt: null, activatedAt: null } } },
    ],
  }, true)
}

// Empty-choice clarification finance check, separate from both tracks: the
// installment is preserved and the admission waits for the student's own
// choice — no seat, no waiting row, no AI eligibility.
export async function eligibleClarificationAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  return filterFinanciallyEligibleByMode(tx, programId, reservations, {
    studyModeChoice: null,
    OR: [{ deferredStudyProgramId: null }, { deferredStudyProgramId: { not: programId } }],
  })
}

// Separate financial-readiness evaluator strictly for AI self-study admissions
// (activation recovery after switch, Quality Center AI financial readiness, and
// student tracking parity). Never admits AI_SELF_STUDY into cohort waitlists or launch.
export async function eligibleAiSelfStudyAdmissions(tx: Prisma.TransactionClient, programId: string, reservations: Reservation[]) {
  // Documented AI choice only. Empty choice is clarification, not AI.
  return filterFinanciallyEligibleByMode(tx, programId, reservations, {
    studyModeChoice: 'AI_SELF_STUDY',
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
// creating a fake plan or losing payments. An admission with NO recorded
// choice is held the same way only when the program's actual policy is
// HUMAN_LED/HYBRID + MINIMUM with no launched cohort; the hold records a
// clarification requirement and never invents the student's choice.
export async function reserveDeferredAdmission(client: PrismaClient, admissionId:string, userId:string, programId:string):Promise<boolean>{
  const application = await client.admissionApplication.findUnique({
    where: { id: admissionId },
    select: {
      deferredStudyProgramId: true,
      studyModeChoice: true,
      learningWaitingRegistration: { select: { userId: true, programId: true, activatedAt: true, releasedAt: true } },
    },
  })
  if (application?.studyModeChoice === 'AI_SELF_STUDY') return false
  if (application?.learningWaitingRegistration) {
    // A documented prior row matching this user/program is legacy evidence
    // even when choice/deferredStudyProgramId are absent; a mismatched row
    // is an explicit inconsistency, never silently activated over.
    if (application.learningWaitingRegistration.userId !== userId ||
        application.learningWaitingRegistration.programId !== programId) {
      throw new Error('DEFERRED_ADMISSION_WAITING_IDENTITY_MISMATCH')
    }
    if (application.learningWaitingRegistration.releasedAt !== null) return false
    if (application.learningWaitingRegistration.activatedAt !== null) return false
    // An already-launched (non-waiting) enrollment is never stopped by an
    // old waiting/clarification record.
    const prior = await client.enrollment.findUnique({
      where: { userId_programId: { userId, programId } }, select: { status: true },
    })
    return !prior || prior.status === WAITING_HUMAN_ENROLLMENT_STATUS
  }
  if (!isHumanLecturerAdmission({ programId, deferredStudyProgramId: application?.deferredStudyProgramId, studyModeChoice: application?.studyModeChoice })) {
    // No recorded choice: only the program's actual human/minimum policy
    // (before any cohort launch) may hold payment activation, for waiting /
    // clarification. Immediate programs keep activating as before.
    const [policyPlan, launched] = await Promise.all([
      client.programLearningPlan.findUnique({ where: { programId }, select: { teachingMode: true, startPolicy: true } }),
      client.learningCohort.findFirst({ where: { programId, activatedAt: { not: null } }, select: { id: true } }),
    ])
    if (!shouldHoldUnchosenAdmissionForHumanPolicy({
      studyModeChoice: application?.studyModeChoice,
      deferredStudyProgramId: application?.deferredStudyProgramId,
      programId, plan: policyPlan, launchedCohort: Boolean(launched),
    })) return false
  }
  for(let attempt=0;attempt<6;attempt++){
    try{
      return await client.$transaction(async tx=>{
        const [admission] = await tx.$queryRaw<{ deferredStudyProgramId: string | null; studyModeChoice: string | null }[]>`
          SELECT "deferredStudyProgramId", "studyModeChoice" FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE NOWAIT
        `
        if (admission?.studyModeChoice === 'AI_SELF_STUDY') return false
        const existing=await tx.learningWaitingRegistration.findUnique({where:{admissionId}})
        if(existing){
          if(existing.userId!==userId||existing.programId!==programId)throw new Error('DEFERRED_ADMISSION_WAITING_IDENTITY_MISMATCH')
          return existing.releasedAt===null&&existing.activatedAt===null
        }
        const explicitHuman = admission?.studyModeChoice === 'HUMAN_LECTURER'
        let holdForClarification = false
        if(!explicitHuman && admission?.deferredStudyProgramId !== programId){
          // Re-check the actual policy under the admission lock: a plan or
          // launch change since the pre-check must not be overridden.
          const [policyPlan, launched] = await Promise.all([
            tx.programLearningPlan.findUnique({ where: { programId }, select: { teachingMode: true, startPolicy: true } }),
            tx.learningCohort.findFirst({ where: { programId, activatedAt: { not: null } }, select: { id: true } }),
          ])
          holdForClarification = shouldHoldUnchosenAdmissionForHumanPolicy({
            studyModeChoice: admission?.studyModeChoice,
            deferredStudyProgramId: admission?.deferredStudyProgramId,
            programId, plan: policyPlan, launchedCohort: Boolean(launched),
          })
          if(!holdForClarification)return false
        }
        const priorEnrollment=await tx.enrollment.findUnique({where:{userId_programId:{userId,programId}},select:{status:true,admissionId:true}})
        if(priorEnrollment&&priorEnrollment.status!==WAITING_HUMAN_ENROLLMENT_STATUS)return false
        if(priorEnrollment&&priorEnrollment.admissionId!==admissionId)return false
        const plan=await tx.programLearningPlan.findUnique({where:{programId},include:{program:{select:{titleAr:true}}}})
        const app=holdForClarification
          ? (await eligibleClarificationAdmissions(tx,programId,[{admissionId,userId,programId}])).get(admissionId) ?? null
          : await readWaitingEligibility(tx,admissionId,userId,programId)
        if(!app)throw new Error('DEFERRED_ADMISSION_NOT_FINANCIALLY_ELIGIBLE')
        if (holdForClarification) {
          // Fail closed without inventing a choice: no ACTIVE enrollment, no
          // waiting-registration row, no studyModeChoice write. The admission
          // stays AWAITING_TUITION until the student clarifies the mode.
          const logged = await tx.auditLog.findFirst({
            where: { entity: 'AdmissionApplication', entityId: admissionId, action: 'LEARNING_STUDY_MODE_CLARIFICATION_REQUIRED' },
            select: { id: true },
          })
          if (!logged) {
            await tx.auditLog.create({
              data: {
                actorId: userId,
                actorName: app.fullName,
                action: 'LEARNING_STUDY_MODE_CLARIFICATION_REQUIRED',
                entity: 'AdmissionApplication',
                entityId: admissionId,
                details: JSON.stringify({ programId, studyModeChoice: null, teachingMode: plan?.teachingMode ?? null, startPolicy: plan?.startPolicy ?? null, planStatus: plan?.status ?? null }),
              },
            })
            if(!isAactTestEmail(app.email))await tx.notification.create({data:{userId,type:'ADMISSION',title:'يلزم استيضاح نمط دراستك',body:'برنامج «'+(plan?.program.titleAr ?? '')+'» — اكتملت متطلباتك المالية، ولم تبدأ مدة دراستك بعد. هذا البرنامج يبدأ بدفعة بمحاضر بشري عند اكتمال العدد، ولم نجد اختيار نمط دراسة محفوظًا لك؛ يرجى التواصل مع الإدارة لاستيضاح اختيارك قبل بدء الدراسة.',link:'dashboard'}})
          }
          return true
        }
        const explicitCohortReady = plan?.status === 'APPROVED' && plan.deferredEnrollmentEnabled &&
          ['HUMAN_LED', 'HYBRID'].includes(plan.teachingMode) && ['MINIMUM', 'MANUAL', 'DATE'].includes(plan.startPolicy)
        if (explicitHuman && !explicitCohortReady) {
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
        // Explicit human intent creates a row only for an approved deferred
        // cohort policy (MINIMUM, MANUAL, DATE). A legacy signed deferred
        // consent already scoped to this programme retains the previous
        // enabled-plan rule; an empty unrecorded choice never reaches here.
        if(!plan?.deferredEnrollmentEnabled || (explicitHuman && !explicitCohortReady))throw new Error('DEFERRED_ADMISSION_PLAN_DISABLED')
        const row=await tx.learningWaitingRegistration.create({data:{admissionId,userId,programId}})
        await tx.auditLog.create({data:{actorId:userId,actorName:app.fullName,action:'LEARNING_WAITING_REGISTERED',entity:'AdmissionApplication',entityId:admissionId,details:JSON.stringify({programId,reservedAt:row.reservedAt})}})
        await notifyLearningStaff(tx,plan.supervisorId,'طالب مؤهل بانتظار الدفعة','برنامج «'+plan.program.titleAr+'» — اكتملت متطلبات التسجيل المالية للطالب '+app.fullName+'.')
        if(!isAactTestEmail(app.email))await tx.notification.create({data:{userId,type:'ADMISSION',title:'تم تأكيد متطلبات تسجيلك المالية',body:'برنامج «'+plan.program.titleAr+'» — أنت بانتظار الدفعة، ولم تبدأ مدة الدراسة بعد.',link:'dashboard'}})
        return true
      },{isolationLevel:'Serializable'})
    }catch(e){
      const known=e&&typeof e==='object'&&'code' in e&&(e.code==='P2034'||(e.code==='P2010'&&['40001','40P01'].includes(String((e as any).meta?.code||''))))
      if(!(isLockNotAvailable(e)||known))throw e
      if(attempt===5)throw new Error('DEFERRED_ADMISSION_LOCK_UNAVAILABLE')
      // A failed NOWAIT/serialization transaction has released all locks.
      // Yield before retrying so the legitimate competing reservation can
      // finish; the next read can then return its existing row idempotently.
      await new Promise(resolve=>setTimeout(resolve,20*(attempt+1)))
    }
  }
  throw new Error('DEFERRED_ADMISSION_RETRY_EXHAUSTED')
}
