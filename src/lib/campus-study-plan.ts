import type { CampusContext } from './campus-context'

export type Reading = { title:string; href?:string; reason?:string }

export function studyPlan(context:CampusContext, programId:string) {
  const program = context.programs.find(p=>p.id===programId)
  if (context.role!=='STUDENT' || program?.state!=='active' || !program.study) return null
  const own = context.cards.filter(c=>c.programId===programId)
  const progress = own.find(c=>c.label==='تقدّمي في الوحدات')
  const assignment = own.find(c=>c.label==='واجبات البرنامج')
  const exams = own.filter(c=>c.label==='امتحانات البرنامج')
  return {
    title:program.title, progress:progress?.detail, reading:progress?.reading,
    unitsHref:progress?.href, assignmentsHref:assignment?.href, examsHref:exams[0]?.href,
    assignments:assignment?.work ?? (assignment ? [assignment.detail] : null),
    exams:exams.filter(c=>!c.passed).map(c=>c.title+' · '+c.detail),
    passed:exams.filter(c=>c.passed).length,
  }
}
export type StudyPlan = NonNullable<ReturnType<typeof studyPlan>>

/** The training hall and employee read exactly the same scoped plan. */
export async function readCampusStudyPlan(programId:string):Promise<StudyPlan|null>{
  const {readCampusContext}=await import('./campus-context')
  return studyPlan(await readCampusContext(programId,true,true,'',true),programId)
}
