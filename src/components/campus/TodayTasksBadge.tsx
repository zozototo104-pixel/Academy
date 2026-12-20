"use client";

import {useState} from "react";
import {dueLabel,todayTaskDestination,validTodayTasks,type CampusTodayTask,type TodayTasksState} from "./campus-today-tasks";

const KIND_LABEL: Record<CampusTodayTask["kind"],string> = {
  reading:"قراءة مستحقة", exam:"امتحان قريب من الإغلاق", meeting:"لقاء قريب",
  lecture:"محاضرة قريبة", payment:"فاتورة تستلزم السداد", appeal:"التماس بانتظار الرد",
  review:"طلب مراجعة بانتظار القرار", decision:"قرار بانتظار الاعتماد",
  intervention:"طالب يحتاج تدخلًا", grading:"عمل بانتظار التصحيح",
};
const button="min-h-11 rounded-lg px-3 text-sm font-bold";
// Floating glass card in a corner: pointer events on the card only, the
// rest of the screen stays the scene's. It never re-renders the 3D scene.
const card="pointer-events-auto w-[min(20rem,calc(100vw-1.5rem))] max-w-full space-y-2 rounded-2xl border border-white/40 bg-white/85 p-3 text-slate-900 shadow-xl backdrop-blur-md";

// «عليك اليوم» badge for any signed-in role. Display and choice only: it
// never starts an exam, pays, or records attendance. The host re-checks
// the account/task and opens the destination only after the walk arrives.
export function TodayTasksBadge({viewer,state,onWalkSelf,onWalkAuto,onRetry}:{
  viewer:"student"|"guest"|"admin"|"supervisor";
  state:TodayTasksState;
  onWalkSelf:(task:CampusTodayTask,destination:string)=>void;
  onWalkAuto:(task:CampusTodayTask,destination:string)=>void;
  onRetry?:()=>void;
}) {
  const [open,setOpen]=useState(true);
  const [dismissed,setDismissed]=useState(false);
  const [chosen,setChosen]=useState<CampusTodayTask|null>(null);
  if(viewer==="guest")return null;
  if(state.status==="loading")return <p role="status" className={card+" text-sm"}>جارٍ التحقق من مهام اليوم…</p>;
  if(state.status==="error")return <section aria-label="عليك اليوم" className={card}>
    <p role="alert" className="text-sm font-bold">تعذّر التحقق من مهام اليوم الآن.</p>
    {onRetry&&<button type="button" className={button+" bg-teal-800 text-white"} onClick={onRetry}>أعد المحاولة</button>}
  </section>;
  const tasks=validTodayTasks(state.tasks);
  // Temporary dismissal folds to the pulsing count only; urgent work is
  // never hidden for good.
  if(dismissed&&tasks.length)return <button type="button" aria-label={"عليك اليوم: "+tasks.length+" مهام قريبة الموعد، إظهار"}
    onClick={()=>setDismissed(false)}
    className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full border border-white/40 bg-white/85 px-3 text-sm font-bold text-slate-900 shadow-xl backdrop-blur-md">
    عليك اليوم
    <span className="inline-flex min-h-6 min-w-6 animate-pulse items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white motion-reduce:animate-none">{tasks.length}</span>
  </button>;
  return <section aria-label="عليك اليوم" className={card}>
    <div className="flex items-center gap-2">
      <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}
        className={button+" flex flex-1 items-center justify-between gap-2 bg-slate-100/80 text-start"}>
        <span>عليك اليوم</span>
        {tasks.length>0&&<span aria-label={tasks.length+" مهام قريبة الموعد"} className="inline-flex min-h-6 min-w-6 animate-pulse items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white motion-reduce:animate-none">{tasks.length}</span>}
      </button>
      {tasks.length>0&&<button type="button" aria-label="إخفاء مؤقت" onClick={()=>setDismissed(true)}
        className={button+" bg-slate-100/80"}>×</button>}
    </div>
    {open&&(!tasks.length
      ? <p className="text-sm">لا مهام قريبة الموعد.</p>
      : <ul className="max-h-[50dvh] space-y-2 overflow-y-auto">{tasks.map(task=><li key={task.kind+":"+task.resourceId} className="rounded-lg border bg-white/70 p-2">
          <button type="button" aria-expanded={chosen===task} onClick={()=>setChosen(chosen===task?null:task)}
            className={button+" w-full break-words bg-slate-50/80 text-start"}>
            <span className="block">{KIND_LABEL[task.kind]} · {task.title}</span>
            <span className="block text-xs font-normal">{task.programName} · {dueLabel(task.dueAt)}</span>
          </button>
          {chosen===task&&<div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={button+" bg-teal-800 text-white"}
              onClick={()=>onWalkSelf(task,todayTaskDestination(task.kind))}>أمشي بنفسي</button>
            <button type="button" className={button+" bg-slate-800 text-white"}
              onClick={()=>onWalkAuto(task,todayTaskDestination(task.kind))}>امشِ تلقائيًا</button>
          </div>}
        </li>)}</ul>)}
  </section>;
}
