export type CampusTodayTask = {
  kind:'reading'|'exam'|'lecture'|'meeting'|'payment';
  programId:string;
  programTitle?:string;
  resourceId:string;
  title:string;
  dueAt?:string;
  endsAt?:string;
  joinOpensAt?:string;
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
