import type { StartPolicy } from './learning-plan-policy'

// This opt-in study path has its own live-teaching readiness gate; it
// never confers official curriculum approval or changes academic rules.
export function usesProgressiveTeachingReadiness(plan:{deferredEnrollmentEnabled:boolean;teachingMode:string;contentPolicy:string}) {
  return plan.deferredEnrollmentEnabled && ['HUMAN_LED','HYBRID'].includes(plan.teachingMode) && ['PROGRESSIVE','LECTURER_MATERIALS','MIXED'].includes(plan.contentPolicy)
}

export function launchErrors(input: {
  status:string; activatedAt:Date|null; scheduledStartAt:Date|null; plannedStartAt:Date|null;
  startPolicy:StartPolicy; planRevision:number; minimumStudents:number|null; maximumStudents:number|null;
}, plan: {revision:number; status:string; deferredEnrollmentEnabled:boolean; programActive:boolean; academicApproved:boolean; supervisorActive:boolean; teachingMode:string; contentPolicy:string; firstTeachingApproved:boolean},
  eligible:number, total:number, existingMembers:number, now=new Date()) {
  const errors:string[]=[]
  if(input.status!=='SCHEDULE_APPROVED'||input.activatedAt)errors.push('invalidCohortState')
  if(!input.scheduledStartAt||input.scheduledStartAt>now||(input.startPolicy==='DATE'&&input.plannedStartAt&&input.scheduledStartAt<input.plannedStartAt))errors.push('scheduledStartAt')
  if(!plan.deferredEnrollmentEnabled||plan.status!=='APPROVED'||input.planRevision!==plan.revision)errors.push('planRevision')
  const progressive=usesProgressiveTeachingReadiness(plan)
  if(!plan.programActive||!plan.supervisorActive||(!progressive&&!plan.academicApproved))errors.push('academicReadiness')
  if(progressive&&!plan.firstTeachingApproved)errors.push('teachingReadiness')
  if(existingMembers)errors.push('existingStudyMembers')
  if(total<Math.max(1,input.minimumStudents??1)||eligible!==total)errors.push('ineligibleRegistration')
  if(input.maximumStudents!==null&&total>input.maximumStudents)errors.push('maximumStudents')
  return errors
}
