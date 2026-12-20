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
export async function studentExamSummary(userId: string, programId: string, unitIds: string[], todayAt?: Date) {
  const context = await windowContextFor(db, userId, programId)
  if (!context || !canModifyEnrollmentStudy({...context.enrollment, program:context.program})) return []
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
    getExamMaxAttempts('UNIT'), getExamMaxAttempts('PROGRAM'),
  ])
  const result: {title:string;detail:string;passed:boolean;examId?:string;action?:'start'|'resume'|'appeal'; todayExam?:{id:string;dueAt:string;expiredUnitId?:string}}[] = []
  for (const exam of [...units,...finals]) {
    const unit = 'unit' in exam
    const semester = unit ? exam.unit.semester : exam.semester
    const title = unit ? 'وحدة «'+exam.unit.title+'» · '+exam.title : 'الفصل '+semester+' · '+exam.title
    const passed = exam.attempts.some(a=>a.passed && (unit ? a.status==='GRADED' : a.appealStatus!=='PENDING'))
    const policy = buildAssessmentPolicy({maxAttempts:unit?unitMax:finalMax,completedAttempts:exam._count.attempts,passed})
    let action: 'start'|'resume'|'appeal'|undefined
    let todayExam: {id:string;dueAt:string;expiredUnitId?:string}|undefined
    const reviewPending = exam.attempts.some(a => a.appealStatus === 'PENDING')
    const lines = ['احتُسبت '+policy.completedAttempts+' من '+policy.maxAttempts]
    if (exam.attempts.some(a=>a.appealStatus==='PENDING')) lines.push('طلب مراجعة الدرجة قيد النظر')
    if (passed) lines.push('اجتزت الامتحان، لا تحتاج إلى محاولة جديدة')
    else {
      lines.push('المتبقي من الحدّ '+policy.attemptsLeft)
      if (exam.attempts.some(a=>a.status==='NEEDS_REVIEW')) lines.push('النتيجة بانتظار المراجعة')
      else if (exam.attempts.some(a=>a.status==='SUBMITTED')) lines.push('التسليم قيد التصحيح')
      else if (exam.attempts.some(a=>a.status==='STARTED') && policy.canAttempt) {
        lines.push('لديك محاولة بدأت بالفعل. افتح الامتحان للتحقق من وقتها')
        if (unit) action='resume'
      }
      else if (policy.canAttempt) {
        const window = await submissionWindowCheck(db,{...context,semester,unitId:unit?exam.unitId:null,...(todayAt ? {now:todayAt,includeClosesAt:true} : {})})
        if (!window.ok) {
          lines.push(window.message)
          if (unit && window.code==='UNIT_WINDOW_ENDED') {
            action='appeal'
            if(todayAt && window.closesAt && !reviewPending && exam.unitId)
              todayExam={id:exam.id,dueAt:window.closesAt.toISOString(),expiredUnitId:exam.unitId}
          }
        }
        else if (unit) {
          action='start'
          if (todayAt && window.closesAt && !reviewPending) todayExam={id:exam.id,dueAt:window.closesAt.toISOString()}
        }
        else if (!unit) {
          const tuition = await enforceSemesterTuitionGate(userId,programId,semester)
          if (!tuition.ok) lines.push(tuition.error)
          else {
            // A saved readiness mark does not authorize a later exam after the
            // preceding approval changes. The real exam route rechecks this.
            const progression = semester >= 2
              ? await (await import('./progression')).progressionGate(
                db, {id:context.enrollment.id,userId,programId}, semester, context.program.category,
              )
              : null
            if (progression && !progression.open)
              lines.push(progression.reasons[0] || 'يجب تقديم امتحان الفصل السابق واعتماد نتيجته.')
            else if (!(await calculateSemesterReadiness(userId,programId,semester)).readyMarked)
              lines.push('لم تؤكد الجاهزية للامتحان في البرنامج بعد')
            else if (todayAt && window.closesAt && !reviewPending) todayExam={id:exam.id,dueAt:window.closesAt.toISOString()}
          }
        }
      } else lines.push('استنفدت المحاولات')
    }
    result.push({title,passed,...(unit ? {examId:exam.id,action} : {}),...(todayExam ? {todayExam} : {}),detail:lines.join(' · ')})
  }
  return result
}
