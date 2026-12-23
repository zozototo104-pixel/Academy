import {db} from './db'
import {studentAdmissionOwnershipWhere} from './student-record-ownership'

/** The admission used by a scoped transcript belongs to the authenticated
 * student AND the actual enrolment's programme. A failed lookup is not a
 * nonexistent admission, and another programme must never substitute it. */
export function readTranscriptProgramAdmission(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],programId:string,
) {
  return db.admissionApplication.findFirst({
    where:{...studentAdmissionOwnershipWhere(user),programId,status:{not:'REJECTED'}},
    orderBy:{createdAt:'desc'},
    select:{id:true,reference:true,fullName:true,country:true,status:true,approvedAt:true,thesisDeadline:true,
      supervisor:{select:{name:true}}},
  })
}

/** In a multi-programme transcript there is no single programme reference
 * or supervisor for the document header. Each row has its own admission. */
export async function readTranscriptAdmissionsForEnrollments(
  user:Parameters<typeof studentAdmissionOwnershipWhere>[0],
  enrollments:readonly {id:string;programId:string}[],
){
  const pairs=await Promise.all(enrollments.map(async en=>
    [en.id,await readTranscriptProgramAdmission(user,en.programId)] as const))
  const byEnrollment=new Map(pairs)
  return {byEnrollment,headerAdmission:enrollments.length===1?byEnrollment.get(enrollments[0].id)??null:null}
}
