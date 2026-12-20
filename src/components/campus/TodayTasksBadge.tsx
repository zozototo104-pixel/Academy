"use client";

import {useState} from "react";
import {campusTaskDestination} from "./campus-guided-walk";
import {validTodayTasks,type CampusTodayTask,type TodayTasksState} from "./campus-today-tasks";

const KIND_LABEL: Record<CampusTodayTask["kind"],string> = {
  reading:"قراءة مستحقة", exam:"امتحان قريب من الإغلاق", meeting:"لقاء قريب",
  lecture:"محاضرة قريبة", payment:"فاتورة تستلزم السداد",
};
const button="min-h-11 rounded-lg px-3 text-sm font-bold";

// «عليك اليوم» badge. Display and choice only: it never starts an exam,
// pays, or records attendance. The host re-checks the account/task and
// opens the destination only after the walk arrives.
export function TodayTasksBadge({viewer,state,onWalkSelf,onWalkAuto,onRetry}:{
  viewer:"student"|"guest"|"admin"|"supervisor";
  state:TodayTasksState;
  onWalkSelf:(task:CampusTodayTask,destination:string)=>void;
  onWalkAuto:(task:CampusTodayTask,destination:string)=>void;
  onRetry?:()=>void;
}) {
  const [open,setOpen]=useState(true);
  const [chosen,setChosen]=useState<CampusTodayTask|null>(null);
  if(viewer!=="student")return null;
  if(state.status==="loading")return <p role="status" className="rounded-xl bg-white p-3 text-sm text-slate-900">جارٍ التحقق من مهام اليوم…</p>;
  if(state.status==="error")return <section aria-label="عليك اليوم" className="space-y-2 rounded-xl bg-white p-3 text-slate-900">
    <p role="alert" className="text-sm font-bold">تعذّر التحقق من مهام اليوم الآن.</p>
    {onRetry&&<button type="button" className={button+" bg-teal-800 text-white"} onClick={onRetry}>أعد المحاولة</button>}
  </section>;
  const tasks=validTodayTasks(state.tasks);
  return <section aria-label="عليك اليوم" className="w-full max-w-full space-y-2 rounded-xl bg-white p-3 text-slate-900">
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}
      className={button+" flex w-full items-center justify-between gap-2 bg-slate-100 text-start"}>
      <span>عليك اليوم</span>
      {tasks.length>0&&<span aria-label={tasks.length+" مهام مستحقة"} className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">{tasks.length}</span>}
    </button>
    {open&&(!tasks.length
      ? <p className="text-sm">لا مهام مستحقة اليوم.</p>
      : <ul className="space-y-2">{tasks.map(task=><li key={task.kind+":"+task.resourceId} className="rounded-lg border p-2">
          <button type="button" aria-expanded={chosen===task} onClick={()=>setChosen(chosen===task?null:task)}
            className={button+" w-full break-words bg-slate-50 text-start"}>
            <span className="block">{KIND_LABEL[task.kind]} · {task.title}</span>
            <span className="block text-xs font-normal">{task.programName}
              {task.dueAt&&<> · {new Intl.DateTimeFormat("ar",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Gaza"}).format(new Date(task.dueAt))}</>}
            </span>
          </button>
          {chosen===task&&<div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={button+" bg-teal-800 text-white"}
              onClick={()=>onWalkSelf(task,campusTaskDestination(task.kind))}>أمشي بنفسي</button>
            <button type="button" className={button+" bg-slate-800 text-white"}
              onClick={()=>onWalkAuto(task,campusTaskDestination(task.kind))}>امشِ تلقائيًا</button>
          </div>}
        </li>)}</ul>)}
  </section>;
}
