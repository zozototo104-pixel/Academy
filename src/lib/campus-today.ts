export type CampusTodayTask = {
  kind:'assignment'|'reading'|'exam'|'lecture'|'meeting'|'payment';
  programId:string;
  programTitle?:string;
  resourceId:string;
  title:string;
  dueAt?:string;
  endsAt?:string;
  joinOpensAt?:string;
}

type AssignmentDeadline = {
  id:string;programId:string;title:string;promptVisible:boolean;dueAt:Date|null;opensAt:Date|null;
  submission:{status:string}|null
}
export function assignmentReminders(rows:AssignmentDeadline[],programId:string,now:Date):CampusTodayTask[]{
  return rows.flatMap(row=>{
    if(row.programId!==programId||!row.promptVisible||!row.dueAt||!row.opensAt||row.opensAt>now||
        (row.submission && row.submission.status!=='NEEDS_REVISION'))return []
    const remaining=+row.dueAt-+now
    if(!(remaining>0&&remaining<=72*3600_000))return []
    return [{kind:'assignment',programId,resourceId:row.id,title:row.title,dueAt:row.dueAt.toISOString()}]
  })
}

export function canRemindPayment(row:{status:string;waiverStatus?:string|null;proofs?:{status:string}[]}) {
  if(row.status!=='UNPAID'||row.waiverStatus==='REQUESTED'||row.waiverStatus==='VERIFIED')return false;
  const proof=row.proofs?.[0]?.status;
  return proof!=='PENDING'&&proof!=='ACCEPTED';
}
export function isExamDueToday(dueAt:string, now:Date) {
  const delta=Date.parse(dueAt)-now.getTime();
  return delta>0&&delta<=24*60*60_000;
}
export function isLectureDueToday(row:{status:string;startsAt:Date;endsAt:Date},now:Date) {
  const at=now.getTime();
  return (row.status==='SCHEDULED'||row.status==='LIVE')&&row.endsAt.getTime()>at&&row.startsAt.getTime()<=at+30*60_000;
}

export function orderTodayTasks(tasks:CampusTodayTask[],programs:{id:string;title:string}[]) {
  const names=new Map(programs.map(p=>[p.id,p.title]));
  const seen=new Set<string>();
  return tasks.filter(task=>{
    const key=JSON.stringify([task.kind,task.programId,task.resourceId]);
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  }).sort((a,b)=>(a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999')).map(task=>({
    ...task,programTitle:task.programTitle || names.get(task.programId),
  }));
}
