import type { LearningPlan, PlanActor } from './learning-plan-policy'
import { learningPlanReviewErrors } from './learning-plan-policy'

// Early publication opens the catalogue/admission process only. It does not
// declare the curriculum ready, generate material, or activate study.
type PublicationPlan = LearningPlan & { deferredEnrollmentEnabled:boolean }
type PublicationProgram = { category:string; active:boolean; registrationStatus:string; description:string; admissionRules:unknown; semestersCount:number|null; hours:number|null; price:number|null; academicApproved:boolean; academicReadinessStatus:string }
export const DEFERRED_STUDY_NOTICE = 'يُستكمل القبول والرسوم وفق الإجراءات المعتادة. لا تبدأ الدراسة أو مدتها بمجرد السداد؛ يبدأ التسجيل الدراسي عند إطلاق الدفعة المعتمدة من الإدارة. قد تُقدّم المواد التعليمية تدريجيًا بحسب الخطة.'
export function hasExplicitAdmissionRules(value:unknown){
  if(typeof value==='string'){try{return hasExplicitAdmissionRules(JSON.parse(value))}catch{return false}}
  if(!value||typeof value!=='object'||Array.isArray(value))return false
  const r=value as Record<string,unknown>
  return Boolean((typeof r.minEducation==='string'&&r.minEducation.trim())||(typeof r.displayNote==='string'&&r.displayNote.trim())||(typeof r.customRules==='string'&&r.customRules.trim())||(Array.isArray(r.requiredDocuments)&&r.requiredDocuments.length)||typeof r.requireMasterForDoctorate==='boolean'||typeof r.allowExperienceEquivalency==='boolean')
}
export function earlyPublicationErrors(actor:PlanActor, plan:PublicationPlan, program:PublicationProgram, supervisorActive:boolean, enrollments:number, admissions:number){
  const errors:string[]=[]
  if(actor.role!=='ADMIN')errors.push('admin')
  if(program.category==='SERVICE')errors.push('studyProgram')
  if(plan.status!=='APPROVED'||learningPlanReviewErrors(plan,supervisorActive).length)errors.push('approvedPlan')
  if(plan.teachingMode==='SELF_STUDY'||plan.contentPolicy==='PRELOADED'||plan.startPolicy==='IMMEDIATE')errors.push('progressivePlan')
  if(program.active&&program.registrationStatus==='OPEN'&&!plan.deferredEnrollmentEnabled)errors.push('alreadyOpen')
  if(enrollments||admissions)errors.push('existingStudents')
  if(program.description.trim().length<40)errors.push('description')
  if(!hasExplicitAdmissionRules(program.admissionRules))errors.push('admissionRules')
  if(!Number.isInteger(program.semestersCount)||program.semestersCount!<1||program.semestersCount!>12)errors.push('semesters')
  if(!Number.isInteger(program.hours)||program.hours!<1)errors.push('hours')
  if(!Number.isInteger(program.price)||program.price!<0)errors.push('price')
  return errors
}
