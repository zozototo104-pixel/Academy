'use client'
import {useRef,useState,type FormEvent} from 'react'

export function DirectorRecommendationAuthor({bookingId}:{bookingId:string}){
  const active=useRef(false)
  const [rationale,setRationale]=useState('')
  const [busy,setBusy]=useState(false)
  const [complete,markComplete]=useState(false)
  const [problem,setProblem]=useState('')
  const submit=async(event:FormEvent)=>{
    event.preventDefault()
    if(active.current||complete||rationale.trim().length<10)return
    active.current=true;setBusy(true);setProblem('')
    try{
      const response=await fetch('/api/campus/director/recommendations',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'recommend',id:bookingId,rationale}),
      })
      const body=await response.json()
      if(response.ok){
        markComplete(true);setRationale('')
      }else if(body?.code==='DIRECTOR_CASE_CHANGED'||body?.code==='DIRECTOR_BOOKING_CLOSED'){
        setProblem('تغيّرت القضية أو انتهت المقابلة. لم تُرسل التوصية.')
      }else setProblem('تعذّر تسجيل التوصية. حدّث الصفحة للتحقق قبل إعادة المحاولة.')
    }catch{setProblem('انقطع الاتصال. حدّث الصفحة لمعرفة ما إذا كانت التوصية مسجّلة.')}
    finally{active.current=false;setBusy(false)}
  }
  if(complete)return <p role="status" className="rounded-lg bg-teal-50 p-3">سُجلت التوصية للمسؤول المخوّل. حدّث الصفحة لعرض حالتها.</p>
  return <form onSubmit={submit} className="space-y-2">
    <label className="block">
      <span className="block font-semibold">مبررات التوصية للمسؤول</span>
      <textarea required rows={3} minLength={10} maxLength={1200} value={rationale}
        onChange={e=>setRationale(e.target.value)} className="block w-full rounded-lg border border-slate-300 p-3"/>
    </label>
    {problem&&<p role="alert" className="text-red-900">{problem}</p>}
    <button disabled={busy||rationale.trim().length<10} className="min-h-11 rounded-lg bg-teal-800 px-4 font-semibold text-white disabled:opacity-50">إرسال التوصية للمراجعة</button>
  </form>
}
