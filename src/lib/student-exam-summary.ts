import { db } from './db'
import { getExamMaxAttempts, EXAM_ATTEMPT_POLICY_SINCE } from './exam-attempt-policy'
import { countedExamAttempts } from './exam-attempt-count'
import { buildAssessmentPolicy } from './assessment-attempt-policy'
import { submissionWindowCheck, windowContextFor } from './semester-lifecycle'
import { canModifyEnrollmentStudy } from './enrollment-status'
import { calculateSemesterReadiness } from './semester-readiness'
import { enforceSemesterTuitionGate } from './tuition-installments'

// The exam detail endpoint may create or expire an attempt. Reading a desk
// answer must never have either side effect. Caller supplies visible units.
type ExamCard = { title: string; detail: string; passed: boolean; examId?: string; action?: 'start' | 'resume' | 'appeal'; todayExam?: { id: string; dueAt: string; expiredUnitId?: string } }

type ExamBlock = Extract<Awaited<ReturnType<typeof submissionWindowCheck>>, {ok: false}>['code'] | 'TUITION' | 'READINESS'

/** Server-only facts. Do not serialize this bundle to a client or AI provider. */
export type StudentExamFact = {
  examId: string; unitId: string | null; programId: string; kind: 'UNIT' | 'SEMESTER'; semester: number; title: string
  attempts: { completed: number; maximum: number; remaining: number }
  gradeReviewPending: boolean
  status: 'PASSED' | 'NEEDS_REVIEW' | 'SUBMITTED' | 'STARTED' | 'AVAILABLE' | 'BLOCKED' | 'EXHAUSTED'
  blockedBy?: ExamBlock
  // A candidate for reviewing the official form, never authorization to start/submit.
  actionHint?: 'start' | 'resume' | 'appeal'
}

export async function studentExamSummary(userId: string, programId: string, unitIds: string[], todayAt?: Date) {
  return (await studentExamReadBundle(userId, programId, unitIds, todayAt, false)).cards
}

/** The caller must derive visible unit IDs and the actor on the server. */
export async function studentExamReadBundle(userId: string, programId: string, unitIds: string[], todayAt?: Date, requireVerifiedRead = true): Promise<{accessible: boolean; cards: ExamCard[]; facts: StudentExamFact[]}> {
  const context = await windowContextFor(db, userId, programId)
  if (!context || !canModifyEnrollmentStudy({...context.enrollment, program:context.program})) return {accessible: false, cards: [], facts: []}
  const attempts = { where: { userId }, select: { status:true, passed:true, appealStatus:true } }
  const _count = { select: { attempts: { where: countedExamAttempts(userId, EXAM_ATTEMPT_POLICY_SINCE) } } }
  const [units, finals, unitMax, finalMax] = await Promise.all([
    db.exam.findMany({
      where: { status:'READY', unit: { programId, id:{in:unitIds} }, questions:{some:{points:{gt:0}}} },
      select: { id:true, title:true, unitId:true, unit:{select:{semester:true,title:true}}, attempts, _count },
      orderBy:{unit:{order:'asc'}},
    }),
    db.programExam.findMany({
      where: { programId,status:'READY',questions:{some:{status:'PUBLISHED',points:{gt:0}}} },
      select: { title:true,id:true,semester:true,attempts,_count }, orderBy:{semester:'asc'},
    }),
    getExamMaxAttempts('UNIT', db, {requireVerifiedRead}), getExamMaxAttempts('PROGRAM', db, {requireVerifiedRead}),
  ])
  const cards: ExamCard[] = []
  const facts: StudentExamFact[] = []
  for (const exam of [...units,...finals]) {
    const unit = 'unit' in exam
    const semester = unit ? exam.unit.semester : exam.semester
    const title = unit ? 'وحدة «'+exam.unit.title+'» · '+exam.title : 'الفصل '+semester+' · '+exam.title
    const passed = exam.attempts.some(a=>a.passed && (unit ? a.status==='GRADED' : a.appealStatus!=='PENDING'))
    const policy = buildAssessmentPolicy({maxAttempts:unit?unitMax:finalMax,completedAttempts:exam._count.attempts,passed})
    let action: 'start'|'resume'|'appeal'|undefined
    let todayExam: {id:string;dueAt:string;expiredUnitId?:string}|undefined
    const reviewPending = exam.attempts.some(a => a.appealStatus === 'PENDING')
    let status: StudentExamFact['status'] = passed ? 'PASSED' : 'EXHAUSTED'
    let blockedBy: ExamBlock | undefined
    const lines = ['احتُسبت '+policy.completedAttempts+' من '+policy.maxAttempts]
    if (exam.attempts.some(a=>a.appealStatus==='PENDING')) lines.push('طلب مراجعة الدرجة قيد النظر')
    if (passed) lines.push('اجتزت الامتحان، لا تحتاج إلى محاولة جديدة')
    else {
      lines.push('المتبقي من الحدّ '+policy.attemptsLeft)
      if (exam.attempts.some(a=>a.status==='NEEDS_REVIEW')) { status='NEEDS_REVIEW'; lines.push('النتيجة بانتظار المراجعة') }
      else if (exam.attempts.some(a=>a.status==='SUBMITTED')) { status='SUBMITTED'; lines.push('التسليم قيد التصحيح') }
      else if (exam.attempts.some(a=>a.status==='STARTED') && policy.canAttempt) {
        status = 'STARTED'
        lines.push('لديك محاولة بدأت بالفعل. افتح الامتحان للتحقق من وقتها')
        if (unit) action='resume'
      }
      else if (policy.canAttempt) {
        const window = await submissionWindowCheck(db,{...context,semester,unitId:unit?exam.unitId:null,requireVerifiedRead,...(todayAt ? {now:todayAt,includeClosesAt:true} : {})})
        if (!window.ok) {
          status = 'BLOCKED'
          blockedBy = window.code
          lines.push(window.message)
          if (unit && window.code==='UNIT_WINDOW_ENDED') {
            action='appeal'
            if(todayAt && window.closesAt && !reviewPending && exam.unitId)
              todayExam={id:exam.id,dueAt:window.closesAt.toISOString(),expiredUnitId:exam.unitId}
          }
        }
        else if (unit) {
          status = 'AVAILABLE'
          action='start'
          if (todayAt && window.closesAt && !reviewPending) todayExam={id:exam.id,dueAt:window.closesAt.toISOString()}
        }
        else if (!unit) {
          const tuition = await enforceSemesterTuitionGate(userId,programId,semester)
          if (!tuition.ok) {
            if (requireVerifiedRead && tuition.code === 'TUITION_ORIGIN_UNVERIFIED') throw new Error('CAMPUS_EXAM_TUITION_UNAVAILABLE')
            status = 'BLOCKED'; blockedBy = 'TUITION'; lines.push(tuition.error)
          }
          else if (!(await calculateSemesterReadiness(userId,programId,semester)).readyMarked) {
            status = 'BLOCKED'; blockedBy = 'READINESS'
            lines.push('لم تؤكد الجاهزية للامتحان في البرنامج بعد')
          } else {
            status = 'AVAILABLE'
            if (todayAt && window.closesAt && !reviewPending) todayExam={id:exam.id,dueAt:window.closesAt.toISOString()}
          }
        }
      } else lines.push('استنفدت المحاولات')
    }
    cards.push({title,passed,...(unit ? {examId:exam.id,action} : {}),...(todayExam ? {todayExam} : {}),detail:lines.join(' · ')})
    facts.push({ examId: exam.id, unitId: unit ? exam.unitId : null, programId, kind: unit ? 'UNIT' : 'SEMESTER', semester, title,
      attempts: { completed: policy.completedAttempts, maximum: policy.maxAttempts, remaining: policy.attemptsLeft },
      status, gradeReviewPending: reviewPending, ...(blockedBy ? { blockedBy } : {}), ...(action ? { actionHint: action } : {}) })
  }
  return { accessible: true, cards, facts }
}
