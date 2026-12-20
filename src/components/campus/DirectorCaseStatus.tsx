'use client'
import {useRef,useState} from 'react'

type Outcome={id:string;caseType:string;status:string;officialDecision:string}
const labels:Record<string,string>={PENDING:'بانتظار القرار',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة'}

export function DirectorCaseStatus(){
  const running=useRef(false)
  const [busy,setBusy]=useState(false)
  const [rows,setRows]=useState<Outcome[]|null>(null)
  const [error,setError]=useState('')
  const load=async()=>{
    if(running.current)return
    running.current=true;setBusy(true);setError('');setRows(null)
    try{
      const response=await fetch('/api/campus/director/recommendations',{cache:'no-store',credentials:'same-origin'})
      if(!response.ok)throw Error()
      const data=await response.json()
      if(!Array.isArray(data?.recommendations))throw Error()
      setRows(data.recommendations)
    }catch{setError('تعذّر التحقق من القرار الحالي. حاول مرة ثانية.')}
    finally{running.current=false;setBusy(false)}
  }
  return <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="font-bold">نتيجة قضيتي</h2>
    <button type="button" disabled={busy} onClick={()=>void load()}
      className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50">
      {busy?'جارٍ التحقق…':'تحقّق من القرار الحالي'}
    </button>
    {error&&<p role="alert" className="text-red-900">{error}</p>}
    {rows&&<div role="status">{rows.length?<ul className="space-y-2">{rows.map(item=><li key={item.id} className="rounded-lg bg-slate-50 p-2">
      <p>{item.caseType==='INSTALLMENT_REJECTED'?'توصية رفض التقسيط':'توصية رفض إعادة الفتح'} · {labels[item.status]??'حالة التوصية غير واضحة'}</p>
      <p>{item.officialDecision==='ORIGINAL_REJECTION'?'الرفض السابق ما زال القرار الرسمي لهذه القضية.':'القرار السابق تغيّر أو لم يعد متاحًا من هذا المكتب؛ راجع مساره الرسمي.'}</p>
    </li>)}</ul>:<p>ما في توصية مسجّلة لقضاياك بعد.</p>}</div>}
  </section>
}
