"use client";

import {useEffect, useState} from "react";
import {CampusService, canOpenService, type Service} from "./CampusService";
import {ReadingDesk,StudyBook} from "./StudyBook";
import type {StudyPlan} from "../../lib/campus-study-plan";

const link = "inline-flex min-h-11 items-center rounded-lg bg-teal-800 px-3 py-2 text-sm font-bold text-white hover:bg-teal-700";

function Work({title,rows,href,empty,open}:{open:(service:Service)=>void;title:string;rows?:string[]|null;href?:string;empty:string}) {
  return <section className="min-w-0 space-y-2 rounded-xl bg-white p-3">
    <h3 className="font-bold text-teal-900">{title}</h3>
    {!rows ? <p>تعذّر جلب السجل. أعد التحديث.</p> : !rows.length ? <p>{empty}</p> :
      <><p>{rows[0]}</p>{rows.length>1 && <details><summary className="cursor-pointer py-2 font-bold text-teal-800">عرض الباقي ({rows.length-1})</summary>
        {rows.slice(1).map((row,i)=><p key={i} className="border-t py-2">{row}</p>)}</details>}</>}
    {href && <button type="button" className={link} onClick={()=>open({href:href!,label:title})}>فتح {title}</button>}
  </section>
}

export function StudyTasks({programId,training=false,lectureReadingOnly=false,onActivitySaved}:{programId:string;training?:boolean;lectureReadingOnly?:boolean;onActivitySaved?:()=>void}) {
  const [turn,flip]=useState(0)
  const [book,read]=useState<Service|null>(null)
  const [service,show]=useState<Service|null>(null)
  function open(target:Service) {
    if(canOpenService(target.href)) {
      if(target.href.startsWith("/unit/"))read(target)
      else show(target)
    }
    else setError("تعذّر فتح هذه الوجهة. حدّث خطة المذاكرة.")
  }
  const [plan,setPlan]=useState<StudyPlan>()
  const [error,setError]=useState("")
  const [revision,refresh]=useState(0)
  useEffect(()=>{
    let request:AbortController|undefined
    async function load(){
      request?.abort()
      setPlan(undefined)
      setError("")
      if (document.hidden) return
      const controller=new AbortController()
      request=controller
      try {
        const result=await fetch('/api/campus/study/plan?programId='+encodeURIComponent(programId),{
          cache:'no-store',signal:controller.signal,
        })
        const body=await result.json()
        if(controller.signal.aborted) return
        if(result.ok) setPlan(body)
        else setError(body.error || "تعذّر تحميل بيانات البرنامج.")
      } catch {
        if(!controller.signal.aborted) setError("تعذّر تحديث خطتك. تحقّق من الاتصال وأعد المحاولة.")
      }
    }
    void load()
    document.addEventListener("visibilitychange",load)
    return ()=>{request?.abort();document.removeEventListener("visibilitychange",load)}
  },[programId,revision])
  const next=plan?.reading?.find(unit=>unit.href)
  const others=plan?.reading?.filter(unit=>unit!==next) ?? []
  return <section aria-label={lectureReadingOnly?"المحاضرات الورقية":training?"أنشطة التدريب":"خطة المذاكرة"} className="space-y-3 rounded-xl bg-slate-100 p-3 text-sm leading-6 text-slate-800 [overflow-wrap:anywhere]">
    {training && <p className="rounded-lg bg-amber-100 p-2 font-bold">فتح الخطة لا يبدأ محاولة. الامتحان والتسليم الرسميان يُحفظان في سجل البرنامج.</p>}
    {service && <CampusService service={service} close={()=>{show(null);refresh(n=>n+1);onActivitySaved?.()}}/>}
    <ReadingDesk reading={!!book} turn={turn}/>
    {book ? <StudyBook onTurn={delta=>flip(n=>delta*(Math.abs(n)+1))} onProgressSaved={()=>{onActivitySaved?.()}} programId={programId} id={book.href.slice(6)}
      close={()=>{read(null);refresh(n=>n+1);onActivitySaved?.()}} full={()=>{show(book);read(null)}}/> : <>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold text-slate-900">{lectureReadingOnly?"المحاضرات الورقية في برنامجك":training?"أنشطة البرنامج":"شو أقرأ وشو أحل؟"} {plan && '· '+plan.title}</h2>
      <button type="button" className={link} onClick={()=>refresh(n=>n+1)}>تحديث الخطة</button>
    </header>
    {error ? <p role="alert">{error}</p> : !plan ? <p role="status">{lectureReadingOnly?"جارٍ جلب الوحدات المتاحة…":"جارٍ جلب وحداتك وواجباتك وامتحاناتك…"}</p> : <>
      <div className={lectureReadingOnly?"grid gap-2":"grid gap-2 sm:grid-cols-3"}>
        <section className="min-w-0 space-y-2 rounded-xl bg-white p-3">
          <h3 className="font-bold text-teal-900">القراءة</h3>
          <p>{plan.progress || "تعذّر التحقق من تقدّم الوحدات."}</p>
          {next?.href && <button type="button" className={link} onClick={()=>open({href:next.href!,label:next.title})}>اقرأ الآن · {next.title}</button>}
          {!next && others.length>0 && <p>{others[0].reason}</p>}
          {others.length>0 && <details><summary className="cursor-pointer py-2 font-bold text-teal-800">وحدات متبقية ({others.length})</summary>
            {others.map((u,i)=><p key={i} className="py-1">{u.href ? <button type="button" className="underline" onClick={()=>open({href:u.href!,label:u.title})}>{u.title}</button> : u.title+' · '+u.reason}</p>)}
          </details>}
          <div className="flex flex-wrap gap-2">
            {plan.unitsHref && <button type="button" className={link} onClick={()=>open({href:plan.unitsHref!,label:"كل الوحدات"})}>كل الوحدات</button>}
            {!lectureReadingOnly && <button type="button" className={link} onClick={()=>open({href:"/dashboard/program/"+encodeURIComponent(programId)+"?section=books",label:"كتب البرنامج"})}>كتب البرنامج</button>}
          </div>
        </section>
        {!lectureReadingOnly && <><Work open={open} title="الواجبات" rows={plan.assignments} href={plan.assignmentsHref} empty="لا يظهر واجب ينتظر تسليمك أو تعديلك."/>
        <Work open={open} title="الامتحانات" rows={plan.examsHref ? plan.exams : null} href={plan.examsHref}
          empty={plan.passed ? 'اجتزت جميع الامتحانات الظاهرة ('+plan.passed+').' : 'لا يظهر امتحان منشور.'}/></>}
      </div>
      <p>{lectureReadingOnly?"القراءة لا تسجّل حضور المحاضرة.":training?"اختر النشاط من برنامجك. فتح الخطة لا يبدأ امتحانًا ولا يسجّل حضورًا.":"يظهر مقعدك تلقائيًا عند الدراسة الفعلية. فتح الخطة لا يبدأ امتحانًا ولا يسجّل حضورًا."}</p>
    </>}
    </>}
  </section>
}
