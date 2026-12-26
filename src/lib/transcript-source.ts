import {db} from './db'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'
import {selectTranscriptAdmission} from './transcript-record'

const transcriptAdmissionSelect={id:true,reference:true,fullName:true,country:true,status:true,approvedAt:true,thesisDeadline:true,
  supervisor:{select:{name:true}}} as const

/** The admission used by a scoped transcript belongs to the authenticated
 * student AND the actual enrolment's programme. The official
 * Enrollment.admissionId link is decisive when present: a mismatch is
 * ambiguous/blocked, never a fallback to another application. Legacy rows
 * without the FK keep the owner + programme rule; when several admissions
 * match and exactly one approved admission cannot be identified, the binding
 * is declared ambiguous instead of silently taking the newest application. */
function transcriptAdmissionQuery(user:Parameters<typeof studentAdmissionOwnershipWhere>[0],programId:string,admissionId?:string|null){
  return {where:{...studentAdmissionOwnershipWhere(user),programId,status:{not:'REJECTED'},...(admissionId?{id:admissionId}:{})},orderBy:{createdAt:'desc' as const}}
}
function bindTranscriptAdmission<T extends {approvedAt?:Date|string|null}>(admissions:readonly T[],admissionId?:string|null){
  if(admissionId)return admissions.length===1?{admission:admissions[0],ambiguous:false}:{admission:null,ambiguous:true}
  return selectTranscriptAdmission(admissions)
}
export async function readTranscriptProgramAdmission(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],programId:string,admissionId?:string|null,
) {
  const admissions=await db.admissionApplication.findMany({...transcriptAdmissionQuery(user,programId,admissionId),select:transcriptAdmissionSelect})
  return bindTranscriptAdmission(admissions,admissionId)
}
/** Grade-only projection shares the identical owned admission resolver;
 * header names, references, country, supervisor and deadlines never load. */
export async function readTranscriptGradeAdmission(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],programId:string,admissionId?:string|null,
){
  const admissions=await db.admissionApplication.findMany({...transcriptAdmissionQuery(user,programId,admissionId),select:{id:true,approvedAt:true}})
  return bindTranscriptAdmission(admissions,admissionId)
}

/** In a multi-programme transcript there is no single programme reference
 * or supervisor for the document header. Each row has its own admission. */
export async function readTranscriptAdmissionsForEnrollments(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],
  enrollments:readonly {id:string;programId:string;admissionId?:string|null}[],
){
  const pairs=await Promise.all(enrollments.map(async en=>
    [en.id,await readTranscriptProgramAdmission(user,en.programId,en.admissionId)] as const))
  const byEnrollment=new Map(pairs.map(([id,result])=>[id,result.admission] as const))
  const ambiguousByEnrollment=new Map(pairs.map(([id,result])=>[id,result.ambiguous] as const))
  return {
    byEnrollment,
    ambiguousByEnrollment,
    headerAdmission:enrollments.length===1?byEnrollment.get(enrollments[0].id)??null:null,
    headerAdmissionAmbiguous:enrollments.length===1
      ? ambiguousByEnrollment.get(enrollments[0].id)??false
      : false,
  }
}
