import type { Prisma } from '@prisma/client'

export type ActivatedWaitingIdentity = { userId: string; programId: string; admissionId: string; enrollmentId: string }
type PriorEnrollment = { id: string; completedUnits: string; examReadiness: string; finalScore: number | null; certificateNo: string | null; academicStartedAt?: Date | null; renewedUntil?: Date | null; extensionDays?: number | null; cohortCurriculumVersionId?: string | null }
export class RecoveredWaitingActivationError extends Error {
  constructor(readonly issues: string[]) { super(issues.join(',')) }
}

// Both launch and same-row free AI switch consume only the original
// ACTIVE->WAITING audit, never a later repair of a partial WAITING row.
export async function readOriginalWaitingRecovery(tx: Prisma.TransactionClient, identity: ActivatedWaitingIdentity): Promise<Record<string,unknown>> {
  const logs=await tx.auditLog.findMany({where:{action:'LEARNING_HUMAN_WAITING_RECOVERED',entity:'AdmissionApplication',entityId:identity.admissionId},orderBy:[{createdAt:'asc'},{id:'asc'}],select:{details:true}})
  const originals:Record<string,unknown>[]=[]
  for(const log of logs){
    let d:Record<string,unknown>
    try{d=JSON.parse(log.details??'')}catch{throw new RecoveredWaitingActivationError(['PARTIAL_WAITING_WITHOUT_ORIGINAL_RECOVERY_AUDIT'])}
    if(d?.previousEnrollmentStatus==='ACTIVE')originals.push(d)
  }
  const original=originals[0],link=original?.linkIdentity as Partial<ActivatedWaitingIdentity>|undefined
  if(originals.length!==1||original?.admissionId!==identity.admissionId||original?.enrollmentId!==identity.enrollmentId||
      link?.admissionId!==identity.admissionId||link?.enrollmentId!==identity.enrollmentId||link?.userId!==identity.userId||link?.programId!==identity.programId)
    throw new RecoveredWaitingActivationError(['PARTIAL_WAITING_WITHOUT_ORIGINAL_RECOVERY_AUDIT'])
  return original
}

// Explicit null is the only evidence that there was no approved deadline.
// For a non-null deadline, recompute and verify the stored original duration;
// the current default thesis duration must never substitute for missing proof.
export function recoveredThesisDeadline(original: Record<string,unknown>, academicStart: Date): Date|null {
  const fail=()=>{throw new RecoveredWaitingActivationError(['ORIGINAL_THESIS_DURATION_UNVERIFIED'])}
  if(!('previousThesisDeadline' in original)||!('originalApprovedAt' in original)||!('thesisDurationMs' in original))return fail()
  if(original.previousThesisDeadline===null){if(original.thesisDurationMs!==null)return fail();return null}
  if(typeof original.previousThesisDeadline!=='string'||typeof original.originalApprovedAt!=='string'||typeof original.thesisDurationMs!=='number')return fail()
  const previous=new Date(original.previousThesisDeadline).getTime(),approved=new Date(original.originalApprovedAt).getTime(),duration=previous-approved
  if(!Number.isFinite(duration)||duration<=0||original.thesisDurationMs!==duration)return fail()
  const result=new Date(academicStart.getTime()+duration);if(!Number.isFinite(result.getTime()))return fail();return result
}

// Launch or free AI switch may not reactivate a recovered enrollment if
// any academic activity appeared since recovery. Call only while holding
// the admission + enrollment locks. The single current cohort membership
// is permitted for that cohort's launch only, never for free AI switch.
export async function readWaitingActivationActivity(tx: Prisma.TransactionClient,row:{userId:string;programId:string;admissionId:string},prior:PriorEnrollment|null,cohortId?:string){
  const priorId=prior?.id??'__none__'
  const [priorStates,priorDecisions,priorApprovals,priorExtensions,unitAttempts,programAttempts,submissions,attendance,thesisSubmissions,certificates,reopenAppeals,graduationRequests,otherMemberships,currentMembership]=await Promise.all([
    prior?tx.enrollmentSemesterState.findMany({where:{enrollmentId:prior.id}}):Promise.resolve([]),
    prior?tx.semesterDecision.findMany({where:{enrollmentId:prior.id},select:{status:true}}):Promise.resolve([]),
    prior?tx.semesterResultApproval.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
    prior?tx.programExtensionRequest.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
    tx.examAttempt.count({where:{userId:row.userId,exam:{unit:{programId:row.programId}}}}),
    tx.programExamAttempt.count({where:{userId:row.userId,exam:{programId:row.programId}}}),
    tx.assignmentSubmission.count({where:{userId:row.userId,assignment:{programId:row.programId}}}),
    tx.lectureAttendance.count({where:{userId:row.userId,session:{series:{programId:row.programId}}}}),
    tx.thesisSubmission.count({where:{admissionId:row.admissionId}}),
    tx.certificate.count({where:{OR:[{admissionId:row.admissionId},{enrollmentId:priorId}]}}),
    prior?tx.reopenAppeal.count({where:{enrollmentId:prior.id}}):Promise.resolve(0),
    tx.graduationRequest.count({where:{OR:[{admissionId:row.admissionId},{enrollmentId:priorId}]}}),
    prior?tx.learningCohortMember.count({where:{enrollmentId:prior.id,...(cohortId?{NOT:{cohortId,releasedAt:null}}:{})}}):Promise.resolve(0),
    prior&&cohortId?tx.learningCohortMember.findFirst({where:{cohortId,enrollmentId:prior.id,releasedAt:null},select:{id:true}}):Promise.resolve(null),
  ])
  const issues:string[]=[]
  if(unitAttempts>0)issues.push('UNIT_EXAM_ATTEMPTS_EXIST')
  if(programAttempts>0)issues.push('PROGRAM_EXAM_ATTEMPTS_EXIST')
  if(submissions>0)issues.push('ASSIGNMENT_SUBMISSIONS_EXIST')
  if(attendance>0)issues.push('LECTURE_ATTENDANCE_EXISTS')
  if(thesisSubmissions>0)issues.push('THESIS_SUBMISSIONS_EXIST')
  if(certificates>0)issues.push('CERTIFICATES_EXIST')
  if(reopenAppeals>0)issues.push('REOPEN_APPEAL_EXISTS')
  if(graduationRequests>0)issues.push('GRADUATION_DECISION_EXISTS')
  if(otherMemberships>0)issues.push('PRIOR_COHORT_MEMBERSHIP_EXISTS')
  if(priorApprovals>0)issues.push('SEMESTER_DECISION_EXISTS')
  if(priorExtensions>0)issues.push('EXTENSION_DECISION_EXISTS')
  if(priorDecisions.some(d=>d.status!=='NONE'))issues.push('NON_NONE_SEMESTER_DECISION_EXISTS')
  if(priorStates.some(st=>st.status==='CLOSED'||st.result!==null||st.approvedScore!==null||st.closedAt!==null||(st.status!=='OPEN'&&st.status!=='SUSPENDED_WAITING')))issues.push('SEMESTER_STATE_EFFECT_EXISTS')
  if(prior){
    let completed:unknown,readiness:unknown
    try{completed=JSON.parse(prior.completedUnits||'[]')}catch{completed=null}
    try{readiness=JSON.parse(prior.examReadiness||'[]')}catch{readiness=null}
    if(!Array.isArray(completed)||completed.length>0)issues.push('COMPLETED_UNITS_EXIST')
    if(!Array.isArray(readiness)||readiness.length>0)issues.push('EXAM_READINESS_MARKED')
    if(prior.finalScore!==null)issues.push('FINAL_SCORE_EXISTS')
    if(prior.certificateNo)issues.push('CERTIFICATE_EXISTS')
    if(prior.academicStartedAt||prior.renewedUntil||(prior.extensionDays??0)>0||prior.cohortCurriculumVersionId)issues.push('ACADEMIC_START_OR_EXTENSION_ALREADY_RECORDED')
  }
  return {priorStates,currentMembership,issues}
}
