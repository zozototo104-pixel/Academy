"use client";

import {useState} from "react";
import {isExpiredStudyTask,shortPhrase,taskKey,tasksForDestination,todayTaskDestination,validTodayTasks,type CampusTodayTask,type TodayTasksState} from "./campus-today-tasks";

const button="min-h-11 rounded-lg px-3 text-sm font-bold";
// Floating glass card: pointer events on the card only, the rest of the
// screen stays the scene's; it never re-renders the 3D scene.
const card="pointer-events-auto w-[min(20rem,calc(100vw-1.5rem))] max-w-full space-y-2 rounded-2xl border border-white/40 bg-white/85 p-3 text-slate-900 shadow-xl backdrop-blur-md";
const dot="inline-flex min-h-6 min-w-6 animate-pulse items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white motion-reduce:animate-none";


// One simple red badge: a few words about the single most important task.
// The rest stay ordered inside, opened on press — nothing stacked on entry
// and no repeat of the existing notifications' text.
export function TodayTasksBadge({viewer,state,onWalkSelf,onWalkAuto,onRetry,directoryMode=false}:{
  directoryMode?:boolean;
  viewer:"student"|"guest"|"admin"|"supervisor";
  state:TodayTasksState;
  onWalkSelf:(task:CampusTodayTask,destination:string)=>void;
  onWalkAuto:(task:CampusTodayTask,destination:string)=>void;
  onRetry?:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [chosenKey,setChosenKey]=useState<string|null>(null);
  if(viewer==="guest")return null;
  if(state.status==="loading")return <p role="status" className={card+" text-sm"}>جارٍ التحقق…</p>;
  if(state.status==="error")return <section aria-label="عليك اليوم" className={card}>
    <p role="alert" className="text-sm font-bold">تعذّر التحقق من مهامك الآن.</p>
    {onRetry&&<button type="button" className={button+" bg-teal-800 text-white"} onClick={onRetry}>أعد المحاولة</button>}
  </section>;
  const all=validTodayTasks(state.tasks);
  const dated=all.filter(task=>task.dueAt!==null);
  const tasks=dated.length?dated:all;
  if(!tasks.length)return null;
  const top=tasks[0];
  return <section aria-label={dated.length?"عليك اليوم":"تذكير مالي"} className={card}>
    <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)}
      className={button+" flex w-full items-center gap-2 bg-slate-100/80 text-start"}>
      {dated.length>0&&<span aria-hidden="true" className={dot}>{dated.length}</span>}
      <span className="flex-1 break-words">{shortPhrase(top)}</span>
      {tasks.length>1&&<span className="text-xs font-normal">و{tasks.length-1} غيرها</span>}
    </button>
    {open&&<ul className="max-h-[min(50dvh,calc(100dvh-13rem))] space-y-2 overflow-y-auto">
      {tasks.map(task=>{
        const key=taskKey(task);
        const expired=isExpiredStudyTask(task);
        return <li key={key} className="rounded-lg border bg-white/70 p-2">
          <button type="button" aria-expanded={chosenKey===key}
            onClick={()=>setChosenKey(chosenKey===key?null:key)}
            className={button+" w-full break-words bg-slate-50/80 text-start"}>
            <span className="block">{shortPhrase(task)}</span>
            <span className="block text-xs font-normal">{task.title} · {task.programName}</span>
          </button>
          {chosenKey===key&&directoryMode&&<button type="button" className={button+" mt-2 w-full bg-teal-800 text-white"}
            onClick={()=>onWalkSelf(task,todayTaskDestination(task))}>افتح من الدليل</button>}
          {chosenKey===key&&!directoryMode&&<div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className={button+" bg-teal-800 text-white"}
              onClick={()=>onWalkSelf(task,todayTaskDestination(task))}>
              {expired?"أمشي بنفسي لموظفة الالتماسات":"أمشي بنفسي"}</button>
            <button type="button" className={button+" bg-slate-800 text-white"}
              onClick={()=>onWalkAuto(task,todayTaskDestination(task))}>امشِ تلقائيًا</button>
          </div>}
        </li>;
      })}

    </ul>}
  </section>;
}

// On arrival at a hall/desk: that place's other tasks, in its own context.
export function HallTodayTasks({tasks,destination,programId,staff=false}:{
  tasks:CampusTodayTask[]; destination:string; programId?:string|null; staff?:boolean;
}) {
  const mine=tasksForDestination(tasks,destination).filter(task=>
    task.scope==="general" || staff || (!!programId && task.programId===programId));
  if(!mine.length)return null;
  return <section aria-label="مهامك هنا" className="space-y-1 rounded-xl bg-white/85 p-3 text-slate-900">
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-bold">مهامك هنا · {mine.length}</summary>
      <ul className="max-h-[30dvh] space-y-2 overflow-auto text-sm [overflow-wrap:anywhere]">{mine.map(task=>
        <li key={taskKey(task)}>{staff && task.programName+" · "}{shortPhrase(task)} · {task.title}</li>)}</ul>
    </details>
  </section>;
}
