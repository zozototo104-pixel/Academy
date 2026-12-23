/** One presentation policy for the official transcript, PDF and campus.
 * A stored score is historical evidence only for a completed enrollment;
 * lack of a current calculation is not an incomplete academic component. */
export type TranscriptGrade =
  | {status:'recorded'|'historical';score:number}
  | {status:'pending'|'unavailable';score:null}

function finiteScore(value:unknown):value is number {
  return typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100
}
export function transcriptGrade(
  enrollmentStatus:string, storedScore?:number|null, gradebook?:{score?:number|null}|null,
):TranscriptGrade {
  if(finiteScore(gradebook?.score))return {status:'recorded',score:gradebook.score}
  // A successful calculator explicitly returns null for incomplete
  // components. Undefined, non-numeric or out-of-range output is failure.
  if(gradebook&&gradebook.score!==null)return {status:'unavailable',score:null}
  if(enrollmentStatus==='COMPLETED'){
    // Same historical gate as calculateFinalGrade: the completion
    // transaction records COMPLETED and the approved final score.
    if(finiteScore(storedScore))return {status:'historical',score:storedScore}
    if(storedScore!=null)return {status:'unavailable',score:null}
  }
  return {status:gradebook?'pending':'unavailable',score:null}
}

/** Consumers use the source's explicit validated status. JSON serialization
 * changes NaN/Infinity to null: reclassifying the raw gradebook afterward
 * would misrepresent unavailable as pending. Only a legacy payload lacking
 * status entirely can use the old fields to infer the state. */
export function transcriptGradeFromRecord(record:{
  status:string;finalScore?:number|null;gradebook?:{score?:number|null}|null;gradeStatus?:unknown
}):TranscriptGrade {
  if(!Object.prototype.hasOwnProperty.call(record,'gradeStatus'))
    return transcriptGrade(record.status,record.finalScore,record.gradebook)
  const status=record.gradeStatus
  if((status==='recorded'||status==='historical')&&finiteScore(record.finalScore)&&
    (status!=='historical'||record.status==='COMPLETED'))return {status,score:record.finalScore}
  if(status==='pending'&&record.finalScore===null)return {status:'pending',score:null}
  return {status:'unavailable',score:null}
}
