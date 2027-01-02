import {db} from './db'
import {isVerifiedStudent,studentAdmissionOwnershipWhere} from './student-record-ownership'
import {readTranscriptGradeAdmission} from './transcript-source'
import {readOfficialTranscriptGrade} from './transcript-grade-source'
import type {CampusTranscriptFocus} from './campus-dialogue-academic-parameters'
import type {TranscriptSummary} from './campus-academic-activity-facts'
import {WAITING_HUMAN_ENROLLMENT_STATUS} from './enrollment-status'

type Actor=Parameters<typeof studentAdmissionOwnershipWhere>[0]&Parameters<typeof isVerifiedStudent>[0]
type FocusedRead={status:'ok';record:NonNullable<TranscriptSummary['programs']>[number]}|{status:'denied'|'empty'|'unavailable'}
/** Read before projection: a status question selects no grades, dates,
 * course or attempt rows; grade/summary use only the exact official grade.
 * The dashboard document still uses its full reader. */
export async function readTranscriptFocusedRecord(user:Actor,programId:string,enrollmentId:string,focus:CampusTranscriptFocus='summary'):Promise<FocusedRead>{
  try{
    if(!isVerifiedStudent(user))return {status:'denied'}
    const where={id:enrollmentId,userId:user.id,programId}
    const identitySelect={id:true,programId:true,status:true,program:{select:{titleAr:true}}} as const
    if(focus==='status'){
      const en=await db.enrollment.findFirst({where,select:identitySelect})
      if(!en)return {status:'empty'}
      if(en.id!==enrollmentId||en.programId!==programId)return {status:'unavailable'}
      return {status:'ok',record:{enrollmentId:en.id,programId:en.programId,title:en.program.titleAr,status:en.status}}
    }
    const en=await db.enrollment.findFirst({where,select:{...identitySelect,admissionId:true,finalScore:true}})
    if(!en)return {status:'empty'}
    if(en.id!==enrollmentId||en.programId!==programId)return {status:'unavailable'}
    const admission=en.status===WAITING_HUMAN_ENROLLMENT_STATUS?{admission:null,ambiguous:false}:await readTranscriptGradeAdmission(user,programId,en.admissionId)
    const {displayedGrade}=await readOfficialTranscriptGrade(user.id,en,{id:admission.admission?.id,ambiguous:admission.ambiguous})
    return {status:'ok',record:{enrollmentId:en.id,programId:en.programId,title:en.program.titleAr,status:en.status,finalScore:displayedGrade.score,gradeStatus:displayedGrade.status}}
  }catch{return {status:'unavailable'}}
}
