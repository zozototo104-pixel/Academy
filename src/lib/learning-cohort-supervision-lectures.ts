import type { Prisma } from '@prisma/client'
import { SupervisionError } from './learning-cohort-supervision'
import { isLecturesEnabledForProgram } from './lectures/config'
import { getProgramStudentIds } from './lectures/manage'
import { deriveEffectiveStatus } from './lectures/student'

type Cursor={at:Date;id:string}
type Summary={eligible:number;joined:number;present:number;absent:number}

// Exact program and cohort must already have been authorized in this transaction.
export async function readCohortSupervisionLectures(tx:Prisma.TransactionClient,cohort:{id:string;programId:string;activatedAt:Date|null},cursor?:Cursor,now=new Date()) {
  if(!isLecturesEnabledForProgram(cohort.programId))throw new SupervisionError('المحاضرات غير مفعّلة لهذا البرنامج',404)
  const limit=25
  const results=await tx.lectureSession.findMany({
    where:{series:{programId:cohort.programId,cohortId:cohort.id},...(cursor?{OR:[{startsAt:{lt:cursor.at}},{startsAt:cursor.at,id:{gt:cursor.id}}]}:{})},
    select:{id:true,title:true,startsAt:true,endsAt:true,status:true},
    orderBy:[{startsAt:'desc'},{id:'asc'}],take:limit+1,
  })
  const rows=results.slice(0,limit).map(r=>({...r,status:deriveEffectiveStatus(r,now)}))
  const counted=cohort.activatedAt?rows.filter(r=>r.status==='LIVE'||r.status==='ENDED'):[]
  const studentIds=counted.length?await getProgramStudentIds(cohort.programId,cohort.id,tx):[]
  const bySession=new Map<string,Summary>(counted.map(r=>[r.id,{eligible:studentIds.length,joined:0,present:0,absent:0}]))
  // Keep each aggregate bounded for large cohorts. No personal attendance row leaves the server.
  for(let i=0;i<studentIds.length;i+=2000){
    const counts=await tx.lectureAttendance.groupBy({
      by:['sessionId','status'],where:{sessionId:{in:counted.map(r=>r.id)},userId:{in:studentIds.slice(i,i+2000)},
        OR:[{status:'JOINED'},{confirmedAt:{not:null},status:{in:['PRESENT','ABSENT']}}]},_count:{_all:true},
    })
    for(const count of counts){
      const summary=bySession.get(count.sessionId)!
      const bucket={JOINED:'joined',PRESENT:'present',ABSENT:'absent'} as const
      summary[bucket[count.status]]+=count._count._all
    }
  }
  const last=rows.at(-1)
  return {rows:rows.map(({id,title,startsAt,endsAt,status})=>({id,title,startsAt,endsAt,status,attendance:bySession.get(id)??null})),
    next:results.length>limit&&last?Buffer.from(JSON.stringify({cohortId:cohort.id,at:last.startsAt.toISOString(),id:last.id})).toString('base64url'):null}
}
