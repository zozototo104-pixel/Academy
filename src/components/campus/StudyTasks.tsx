"use client";

import {useEffect, useState} from "react";
import type {StudyPlan} from "../../lib/campus-study-plan";

const link = "inline-flex min-h-11 items-center rounded-lg bg-teal-800 px-3 py-2 text-sm font-bold text-white hover:bg-teal-700";

function Work({title,rows,href,empty}:{title:string;rows?:string[]|null;href?:string;empty:string}) {
  return <section className="min-w-0 space-y-2 rounded-xl bg-white p-3">
    <h3 className="font-bold text-teal-900">{title}</h3>
    {!rows ? <p>تعذّر جلب السجل. أعد التحديث.</p> : !rows.length ? <p>{empty}</p> :
      <><p>{rows[0]}</p>{rows.length>1 && <details><summary className="cursor-pointer py-2 font-bold text-teal-800">عرض الباقي ({rows.length-1})</summary>
        {rows.slice(1).map((row,i)=><p key={i} className="border-t py-2">{row}</p>)}</details>}</>}
    {href && <a className={link} href={href} target="_blank" rel="noopener noreferrer">فتح {title}</a>}
  </section>
}

export function StudyTasks({programId}:{programId:string}) {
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
  return <section aria-label="خطة المذاكرة" className="space-y-3 rounded-xl bg-slate-100 p-3 text-sm leading-6 text-slate-800 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-bold text-slate-900">شو أقرأ وشو أحل؟ {plan && '· '+plan.title}</h2>
      <button type="button" className={link} onClick={()=>refresh(n=>n+1)}>تحديث الخطة</button>
    </header>
    {error ? <p role="alert">{error}</p> : !plan ? <p role="status">جارٍ جلب وحداتك وواجباتك وامتحاناتك…</p> : <>
      <div className="grid gap-2 sm:grid-cols-3">
        <section className="min-w-0 space-y-2 rounded-xl bg-white p-3">
          <h3 className="font-bold text-teal-900">القراءة</h3>
          <p>{plan.progress || "تعذّر التحقق من تقدّم الوحدات."}</p>
          {next?.href && <a className={link} href={next.href} target="_blank" rel="noopener noreferrer">اقرأ الآن · {next.title}</a>}
          {!next && others.length>0 && <p>{others[0].reason}</p>}
          {others.length>0 && <details><summary className="cursor-pointer py-2 font-bold text-teal-800">وحدات متبقية ({others.length})</summary>
            {others.map((u,i)=><p key={i} className="py-1">{u.href ? <a className="underline" href={u.href} target="_blank" rel="noopener noreferrer">{u.title}</a> : u.title+' · '+u.reason}</p>)}
          </details>}
          {plan.unitsHref && <a className="block py-2 text-teal-800 underline" href={plan.unitsHref} target="_blank" rel="noopener noreferrer">كل الوحدات</a>}
        </section>
        <Work title="الواجبات" rows={plan.assignments} href={plan.assignmentsHref} empty="لا يظهر واجب ينتظر تسليمك أو تعديلك."/>
        <Work title="الامتحانات" rows={plan.examsHref ? plan.exams : null} href={plan.examsHref}
          empty={plan.passed ? 'اجتزت جميع الامتحانات الظاهرة ('+plan.passed+').' : 'لا يظهر امتحان منشور.'}/>
      </div>
      <p>يظهر مقعدك تلقائيًا عند الدراسة الفعلية. فتح الخطة لا يبدأ امتحانًا ولا يسجّل حضورًا.</p>
    </>}
  </section>
}
