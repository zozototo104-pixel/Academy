'use client'

import {useEffect,useState} from 'react'
import {DirectorBrief,type Brief} from './DirectorBrief'
import {DirectorInterviewChat} from './DirectorInterviewChat'
import {DirectorRecommendationAuthor} from './DirectorRecommendationAuthor'

type Visit={brief:Brief|null;id:string;summary:string;startsAt:string;endsAt:string;live:boolean;canRecommend:boolean;preparing?:true}
const time=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})

export function DirectorReviewerVisits({initial}:{initial:Visit[]}){
  const [visits,setVisits]=useState(initial)
  const [problem,setProblem]=useState('')
  useEffect(()=>{
    let pending:AbortController|null=null
    let denied=false
    const refresh=async()=>{
      if(denied||pending||document.hidden)return
      const controller=new AbortController()
      pending=controller
      try{
        const response=await fetch('/api/campus/director/reviewer-visits',{cache:'no-store',credentials:'same-origin',signal:controller.signal})
        if(controller.signal.aborted)return
        if([401,403,404].includes(response.status)){
          denied=true
          setVisits([]);setProblem('لم تعد صفحة المقابلات متاحة لهذا الحساب.')
          return
        }
        if(!response.ok)throw Error()
        const data=await response.json()
        if(!controller.signal.aborted&&Array.isArray(data?.visits)){
          setVisits(data.visits);setProblem('')
        }
      }catch{
        if(!controller.signal.aborted)setProblem('تعذّر تحديث مواعيد المقابلات. المسودة ما زالت محفوظة في الصفحة.')
      }finally{
        if(pending===controller)pending=null
      }
    }
    const timer=window.setInterval(refresh,12_000)
    const changed=()=>{
      if(document.hidden){
        pending?.abort()
        return
      }
      void refresh()
    }
    document.addEventListener('visibilitychange',changed)
    window.addEventListener('online',refresh)
    return ()=>{
      window.clearInterval(timer)
      pending?.abort()
      document.removeEventListener('visibilitychange',changed)
      window.removeEventListener('online',refresh)
    }
  },[])
  return <section className="space-y-4 rounded-2xl border bg-white p-5">
    <h2 className="text-xl font-bold">معاينة المقابلات والتوصيات</h2>
    {problem&&<p role="alert" className="text-red-900">{problem}</p>}
    {!problem&&!visits.length&&<p role="status">ما في مقابلة مؤهلة الآن. القائمة تتحدّث تلقائيًا عند وصول الطالب.</p>}
    {visits.map(visit=><article key={visit.id} className="space-y-2 rounded-xl border p-4">
      <p className="font-bold">{visit.preparing?'بانتظار صاحب القضية · للتهيّؤ فقط':visit.live?'صاحب القضية دخل المقابلة':'انتهت المقابلة'} · {time.format(new Date(visit.startsAt))} بتوقيت غزة</p>
      <DirectorBrief brief={visit.brief}/>
      <p className="whitespace-pre-wrap break-words">{visit.summary}</p>
      {visit.live&&<div key="chat"><DirectorInterviewChat bookingId={visit.id}/></div>}
      {visit.canRecommend&&<div key="draft"><DirectorRecommendationAuthor bookingId={visit.id}/></div>}
    </article>)}
  </section>
}
