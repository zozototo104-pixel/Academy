'use client'

import {useRef,useState} from 'react'
const labels:Record<string,string>={
  PENDING:'بانتظار قرارك',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة',
  DIRECTOR_CASE_CHANGED:'تغيّر القرار الرسمي. لم تُحسم التوصية.',
  DIRECTOR_RECOMMENDATION_ALREADY_DECIDED:'حُسمت من جلسة أخرى. حدّث الصفحة.',
  DIRECTOR_RECOMMENDATION_CHANGED_RETRY:'تغيّرت التوصية أثناء العمل. حدّث الصفحة.',
}

export function DirectorRecommendationDecision({id,initial,onDecision}:{id:string;initial:string;onDecision?:()=>void}){
  const [state,setState]=useState(initial)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const pending=useRef(false)
  const decide=async(action:'approve'|'reject')=>{
    if(pending.current)return
    pending.current=true
    setBusy(true);setError('')
    try{
      const response=await fetch('/api/campus/director/recommendations',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id,action}),
      })
      const body=await response.json()
      if(response.ok && ['APPROVED_NOT_EXECUTED','REJECTED'].includes(body.code)){setState(body.code);onDecision?.()}
      else setError(labels[body?.code]??'تعذّر تسجيل القرار. حدّث الصفحة وحاول مجددًا.')
    }catch{setError('انقطع الاتصال. حدّث الصفحة للتحقق من النتيجة قبل المحاولة.')}
    finally{pending.current=false;setBusy(false)}
  }
  const button='min-h-11 rounded-lg px-4 py-2 font-bold disabled:opacity-50'
  return <section className="space-y-3 border-t border-slate-200 pt-4">
    <p role="status" className="font-bold">{labels[state]??'الحالة غير متاحة'}</p>
    {error&&<p role="alert" className="text-red-800">{error}</p>}
    <p>الموافقة هنا على التوصية فقط. لا تُفتح محاولة ولا يتغير قرار أكاديمي أو مالي تلقائيًا.</p>
    {state==='PENDING'&&<div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className={button+' bg-teal-800 text-white'} onClick={()=>void decide('approve')}>اعتمد التوصية فقط</button>
      <button type="button" disabled={busy} className={button+' border border-red-800 text-red-900'} onClick={()=>void decide('reject')}>ارفض التوصية</button>
    </div>}
  </section>
}
