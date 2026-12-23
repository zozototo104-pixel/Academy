import {db} from './db'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'
import {selectTranscriptAdmission} from './transcript-record'

/** The admission used by a scoped transcript belongs to the authenticated
 * student AND the actual enrolment's programme. A failed lookup is not a
 * nonexistent admission, and another programme must never substitute it.
 * AdmissionApplication has no enrollment foreign key, so when owner +
 * programme matches several admissions and exactly one approved admission
 * cannot be identified, the binding is declared ambiguous (admission null)
 * instead of silently taking the newest application. */
export async function readTranscriptProgramAdmission(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],programId:string,
) {
  const admissions=await db.admissionApplication.findMany({
    where:{...studentAdmissionOwnershipWhere(user),programId,status:{not:'REJECTED'}},
    orderBy:{createdAt:'desc'},
    select:{id:true,reference:true,fullName:true,country:true,status:true,approvedAt:true,thesisDeadline:true,
      supervisor:{select:{name:true}}},
  })
  return selectTranscriptAdmission(admissions)
}

/** In a multi-programme transcript there is no single programme reference
 * or supervisor for the document header. Each row has its own admission. */
export async function readTranscriptAdmissionsForEnrollments(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],
  enrollments:readonly {id:string;programId:string}[],
){
  const pairs=await Promise.all(enrollments.map(async en=>
    [en.id,await readTranscriptProgramAdmission(user,en.programId)] as const))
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
