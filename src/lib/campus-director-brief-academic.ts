import {db} from './db'
import {readDirectorAcademicEvidence,type AcademicSource} from './campus-director-academic-evidence'

type Scope = {ownerId:string;programId:string;enrollmentId:string;semester:number;unitId:string|null}
type ReadScope = { source:'UNIT'|'SEMESTER'|'EXCEPTIONAL'; state:'PENDING'|'REVIEWED'|'OPEN'|'DECIDED' }
export type DirectorAcademicReviewStatus = ReadScope

// Caller grants access to the original rejected case before requesting
// related statuses. Return no reasons, grades or executable decisions.
export async function readDirectorBriefAcademicStatuses(scope:Scope):Promise<ReadScope[]> {
  const {ownerId,programId,enrollmentId,semester,unitId}=scope
  const examScope={userId:ownerId,status:'GRADED',appealStatus:{in:['PENDING','REVIEWED']}}
  const sameCase={ownerId,programId,enrollmentId,semester}
  const options={orderBy:[{createdAt:'desc' as const},{id:'desc' as const}],select:{id:true} as const}
  const entries:{source:AcademicSource;caseId:string}[]=[]
  if(unitId!==null){
    const unit=await db.examAttempt.findFirst({...options,where:{...examScope,exam:{unit:{id:unitId,programId,semester}}}})
    if(unit)entries.push({source:'UNIT',caseId:unit.id})
  }else{
    const [exam,exception]=await Promise.all([
      db.programExamAttempt.findFirst({...options,where:{...examScope,exam:{programId,semester}}}),
      db.exceptionalReview.findFirst({...options,where:{userId:ownerId,programId,enrollmentId,semester,status:{in:['OPEN','DECIDED']}}}),
    ])
    if(exam)entries.push({source:'SEMESTER',caseId:exam.id})
    if(exception)entries.push({source:'EXCEPTIONAL',caseId:exception.id})
  }
  const evidence=await Promise.all(entries.map(record=>readDirectorAcademicEvidence({
    ...sameCase,...record,...(record.source==='UNIT'&&unitId?{unitId}:{}),
  })))
  return evidence.flatMap((row):ReadScope[]=>{
    if(!row)return []
    if((row.source==='UNIT'||row.source==='SEMESTER')&&(row.state==='PENDING'||row.state==='REVIEWED'))
      return [{source:row.source,state:row.state}]
    if(row.source==='EXCEPTIONAL'&&(row.state==='OPEN'||row.state==='DECIDED'))
      return [{source:row.source,state:row.state}]
    return []
  })
}
