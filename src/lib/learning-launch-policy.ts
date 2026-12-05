import type { StartPolicy } from './learning-plan-policy'

export function launchErrors(input: {
  status:string; activatedAt:Date|null; scheduledStartAt:Date|null; plannedStartAt:Date|null;
  startPolicy:StartPolicy; planRevision:number; minimumStudents:number|null; maximumStudents:number|null;
}, plan: {revision:number; status:string; deferredEnrollmentEnabled:boolean; programActive:boolean; academicApproved:boolean; supervisorActive:boolean},
  eligible:number, total:number, existingMembers:number, now=new Date()) {
  const errors:string[]=[]
  if(input.status!=='SCHEDULE_APPROVED'||input.activatedAt)errors.push('invalidCohortState')
  if(!input.scheduledStartAt||input.scheduledStartAt>now||(input.startPolicy==='DATE'&&input.plannedStartAt&&input.scheduledStartAt<input.plannedStartAt))errors.push('scheduledStartAt')
  if(!plan.deferredEnrollmentEnabled||plan.status!=='APPROVED'||input.planRevision!==plan.revision)errors.push('planRevision')
  if(!plan.programActive||!plan.supervisorActive||!plan.academicApproved)errors.push('academicReadiness')
  if(existingMembers)errors.push('existingStudyMembers')
  if(total<Math.max(1,input.minimumStudents??1)||eligible!==total)errors.push('ineligibleRegistration')
  if(input.maximumStudents!==null&&total>input.maximumStudents)errors.push('maximumStudents')
  return errors
}
