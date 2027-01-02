import {calculateFinalGrade} from './final-grade'
import {transcriptGrade, type TranscriptGrade} from './transcript-grade'
import {transcriptGradebookPlan} from './transcript-record'
import {WAITING_HUMAN_ENROLLMENT_STATUS} from './enrollment-status'

/** The official JSON document and the campus projection use the same
 * gradebook ambiguity gate, calculator, and historical presentation. */
export async function readOfficialTranscriptGrade(
  userId:string,enrollment:{programId:string;status:string;finalScore?:number|null},
  admission:{id:string|null|undefined;ambiguous:boolean},
){
  if(enrollment.status===WAITING_HUMAN_ENROLLMENT_STATUS)return {displayedGrade:{status:'pending',score:null} as TranscriptGrade,finalGrade:null,gradeUnavailableReason:null}
  const plan=transcriptGradebookPlan({ambiguous:admission.ambiguous,admissionId:admission.id})
  const finalGrade=plan.kind==='blocked'?null:await calculateFinalGrade({userId,programId:enrollment.programId,admissionId:plan.admissionId}).catch(error=>{
    console.warn('Failed to calculate transcript final grade.',error);return null
  })
  const displayedGrade=transcriptGrade(enrollment.status,enrollment.finalScore,finalGrade)
  return {displayedGrade,finalGrade,gradeUnavailableReason:plan.kind==='blocked'&&displayedGrade.status==='unavailable'?plan.reason:null}
}
