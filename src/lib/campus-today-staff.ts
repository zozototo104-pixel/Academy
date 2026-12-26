import {db} from './db'
import {supervisorAppealScope} from './supervisor-appeal-scope'
import {staffLectureScope} from './campus-staff'
import {readSupervisorTodayMeetings} from './campus-today-meetings'
import {isLecturesEnabled,isLecturesEnabledForProgram,parseLecturePilotProgramIds} from './lectures/config'

const HOUR=3_600_000
const past=(at:Date,ms:number)=>new Date(at.getTime()-ms)
const future=(at:Date,ms:number)=>new Date(at.getTime()+ms)

type StaffTodayActor={id:string;role:'ADMIN'|'SUPERVISOR'}

export function staffTodayLectureScope(actor:StaffTodayActor,env:Record<string,string|undefined>=process.env) {
  if (!isLecturesEnabled(env)) return null
  const pilotIds=parseLecturePilotProgramIds(env.LECTURES_PILOT_PROGRAM_IDS)
  return {...staffLectureScope(actor),...(pilotIds.length ? {series:{programId:{in:pilotIds}}} : {})}
}

function appealScopeKey(scope:Awaited<ReturnType<typeof supervisorAppealScope>>) {
  if(scope===null)return 'none'
  if(!('OR' in scope)||!scope.OR)return 'all'
  return JSON.stringify([...new Set(scope.OR.map(row=>JSON.stringify([row.userId,row.programId])))].sort())
}

export async function readStaffToday(actor:StaffTodayActor,at:Date) {
  const scope=await supervisorAppealScope(actor)
  const lectureScope=staffTodayLectureScope(actor)
  const [initialAppeals,lectures,meetings]=await Promise.all([
    // The canonical supervisor scope binds the current supervisor to each user/program pair.
    scope===null ? [] : db.reopenAppeal.findMany({
      where:{...scope,status:'PENDING',decisionDeadline:{gte:past(at,30*24*HOUR),lte:future(at,72*HOUR)}},
      select:{id:true,programId:true,decisionDeadline:true},
      orderBy:[{decisionDeadline:'asc'},{id:'asc'}],
      take:50,
    }),
    // Apply deployment eligibility before the cap so disabled programs cannot hide an eligible session.
    lectureScope===null ? [] : db.lectureSession.findMany({
      where:{...lectureScope,status:{in:['SCHEDULED','LIVE']},
        startsAt:{lte:future(at,HOUR/2)},endsAt:{gt:at}},
      select:{id:true,title:true,startsAt:true,endsAt:true,series:{select:{programId:true}}},
      orderBy:[{startsAt:'asc'},{id:'asc'}],
      take:50,
    }),
    readSupervisorTodayMeetings(actor,at),
  ])
  // A supervisor transfer or decision may commit while the first queue
  // read is in flight. Reapply the current authoritative scope and state
  // to only those candidate rows; never return the stale prior assignment.
  let appeals=initialAppeals
  if(initialAppeals.length){
    const freshScope=await supervisorAppealScope(actor)
    if(appealScopeKey(freshScope)!==appealScopeKey(scope)) throw Error('TODAY_STAFF_SCOPE_CHANGED')
    appeals=freshScope===null ? [] : await db.reopenAppeal.findMany({
      where:{...freshScope,id:{in:initialAppeals.map(row=>row.id)},status:'PENDING',
        decisionDeadline:{gte:past(at,30*24*HOUR),lte:future(at,72*HOUR)}},
      select:{id:true,programId:true,decisionDeadline:true},
      orderBy:[{decisionDeadline:'asc'},{id:'asc'}],
    })
  }
  // Check after retrieving both the queue and current meetings. A changed
  // assignment is a stale snapshot, not an authoritative empty queue.
  if(actor.role==='SUPERVISOR'&&appealScopeKey(await supervisorAppealScope(actor))!==appealScopeKey(scope))
    throw Error('TODAY_STAFF_SCOPE_CHANGED')
  const tasks = [
    ...appeals.map(row=>({kind:'appeal' as const,programId:row.programId,resourceId:row.id,
      title:'التماس إعادة فتح بانتظار المراجعة',dueAt:row.decisionDeadline.toISOString()})),
    ...lectures.filter(row=>isLecturesEnabledForProgram(row.series.programId)).map(row=>({kind:'lecture' as const,
      programId:row.series.programId,resourceId:row.id,title:row.title,dueAt:row.startsAt.toISOString(),endsAt:row.endsAt.toISOString()})),
    ...meetings,
  ]
  const ids=[...new Set(tasks.map(row=>row.programId))]
  const programs=ids.length ? await db.program.findMany({where:{id:{in:ids}},select:{id:true,titleAr:true}}) : []
  return labelStaffTodayPrograms(tasks,programs)
}

export function labelStaffTodayPrograms<T extends {programId:string}>(tasks:T[],programs:{id:string;titleAr:string}[]) {
  // Admissions keep the title used when the student applied. The badge
  // must show the current title for that exact program, not that snapshot.
  const names=new Map(programs.map(row=>[row.id,row.titleAr]))
  return tasks.flatMap(task=>{
    const programTitle=names.get(task.programId)
    return programTitle ? [{...task,programTitle}] : []
  })
}
