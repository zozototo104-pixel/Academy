import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import type { LectureActor } from './manage'

// A scoped lecture or recording never grants program-wide privileges.
// Membership and activation are checked using the real enrollment.
export type LectureAudience = { programId:string; cohortId?:string|null }

export function activatedCohortWhere(programId:string, userId?:string,enrollmentIds?:readonly string[]):Prisma.LearningCohortWhereInput {
  return {programId,status:'SCHEDULE_APPROVED',activatedAt:{not:null},...(userId?{members:{some:{releasedAt:null,enrollment:{userId,programId,...(enrollmentIds?{id:{in:[...enrollmentIds]},status:'ACTIVE'}:{})}}}}:{})}
}

// Compatible with the series and video relations; each OR arm binds its
// program explicitly so an inconsistent cross-program reference fails closed.
export function studentLectureAudience(userId:string,programIds:string[],enrollmentIds?:readonly string[]) {
  return {programId:{in:programIds},...(enrollmentIds?{program:{is:{enrollments:{some:{userId,status:'ACTIVE',id:{in:[...enrollmentIds]}}}}}}:{}),OR:[{cohortId:null},...programIds.map(programId=>({programId,cohort:{is:activatedCohortWhere(programId,userId,enrollmentIds)}}))]}
}
export async function isCohortLectureMember(userId:string,audience:LectureAudience){
  if(!audience.cohortId)return true
  return Boolean(await db.learningCohort.findFirst({where:{id:audience.cohortId,...activatedCohortWhere(audience.programId,userId)},select:{id:true}}))
}
export async function canManageCohortAudience(actor:LectureActor,audience:LectureAudience){
  if(!audience.cohortId)return false
  return Boolean(await db.learningCohort.findFirst({where:{id:audience.cohortId,...activatedCohortWhere(audience.programId),...(actor.role==='ADMIN'?{}:{plan:{supervisorId:actor.id}})},select:{id:true}}))
}

// The audience is fixed when a recording is created, independently of its
// optional linked session. Deleting/detaching the session cannot publish it.
export async function resolveVideoAudience(programId:string,cohortId:string|undefined,sessionId:string|undefined){
  if(!sessionId)return {ok:true as const,cohortId:cohortId??null}
  const session=await db.lectureSession.findFirst({where:{id:sessionId,series:{programId}},select:{series:{select:{cohortId:true}}}})
  if(!session)return {ok:false as const}
  const linked=session.series?.cohortId??null
  if(cohortId!==undefined&&cohortId!==linked)return {ok:false as const}
  return {ok:true as const,cohortId:linked}
}

// Staff can prepare lecture schedules before the approved cohort starts.
// This never changes activatedCohortWhere or any student/video audience.
export function prelaunchCohortWhere(programId:string,planRevision:number):Prisma.LearningCohortWhereInput {
  return {programId,planRevision,status:'SCHEDULE_APPROVED',activatedAt:null,scheduledStartAt:{not:null},
    plan:{revision:planRevision,status:'APPROVED',deferredEnrollmentEnabled:true,teachingMode:{in:['HUMAN_LED','HYBRID']},contentPolicy:{not:'PRELOADED'},program:{active:true},supervisor:{role:'SUPERVISOR',status:'ACTIVE'}},
    waitingRegistrations:{some:{activatedAt:null}},members:{none:{releasedAt:null}}}
}
export async function getCohortSchedulingAudience(actor:LectureActor,audience:LectureAudience){
  if(!audience.cohortId)return null
  const assigned=actor.role==='ADMIN'?{}:{supervisorId:actor.id}
  const plan=await db.programLearningPlan.findFirst({where:{programId:audience.programId,...assigned},select:{revision:true}})
  if(!plan)return null
  return db.learningCohort.findFirst({where:{id:audience.cohortId,OR:[activatedCohortWhere(audience.programId),prelaunchCohortWhere(audience.programId,plan.revision)],plan:assigned},select:{id:true,activatedAt:true,scheduledStartAt:true}})
}
