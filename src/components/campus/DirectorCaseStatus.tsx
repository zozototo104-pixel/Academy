'use client'
import {InRoomAction} from './CampusService'
import {ReopenAppeal} from '@/components/aact/ReopenAppeal'
import {useEffect,useRef,useState} from 'react'
import {directorCaseKindLabel} from '@/lib/campus-director-case-label'
import {updateDirectorHistory,type DirectorHistory} from '@/lib/campus-director-case-history'

type Outcome={reopenScope?:{programId:string;semester:number;unitId:string|null};planId?:string;rejectionReason?:string;executedAt?:string;id:string;caseType:string;status:string;officialDecision:string}
const labels:Record<string,string>={EXECUTED:'منفّذة بقرار رسمي',PENDING:'بانتظار القرار',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة'}

export function DirectorCaseStatus({viewerId}:{viewerId:string}){
  const running=useRef(false)
  const [busy,setBusy]=useState(false)
  const [{rows,nextCursor},setHistory]=useState<DirectorHistory<Outcome>>({rows:null,nextCursor:null})
  const [error,setError]=useState('')
  const load=async(id='',cursor='')=>{
    if(running.current)return
    running.current=true;setBusy(true);setError('')
    if(!cursor)setHistory({rows:null,nextCursor:null})
    try{
      const query=new URLSearchParams()
      if(id)query.set('id',id)
      else if(cursor)query.set('cursor',cursor)
      const response=await fetch('/api/campus/director/recommendations'+(query.size?'?'+query.toString():''),{cache:'no-store',credentials:'same-origin'})
      if(!response.ok)throw Error()
      const data=await response.json()
      if(!Array.isArray(data?.recommendations))throw Error()
      const received:DirectorHistory<Outcome>={rows:data.recommendations,
        nextCursor:typeof data.nextCursor==='string'&&data.nextCursor?data.nextCursor:null}
      setHistory(previous=>updateDirectorHistory(previous,received,Boolean(cursor)))
    }catch{
      setHistory(previous=>updateDirectorHistory(previous,null,Boolean(cursor)))
      setError(cursor?'تعذّر تحميل التوصيات الأقدم. القائمة الحالية ما زالت أمامك؛ حاول مرة ثانية.':'تعذّر التحقق من القرار الحالي. حاول مرة ثانية.')
    }
    finally{running.current=false;setBusy(false)}
  }
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('decision')
    if(!id)return
    const timer=window.setTimeout(()=>void load(id),0)
    return ()=>window.clearTimeout(timer)
  },[])
  return <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="font-bold">نتيجة قضيتي</h2>
    <button type="button" disabled={busy} onClick={()=>void load()}
      className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold disabled:opacity-50">
      {busy?'جارٍ التحقق…':'تحقّق من القرار الحالي'}
    </button>
    {error&&<p role="alert" className="text-red-900">{error}</p>}
    {rows&&<div role="status">{rows.length?<ul className="space-y-2">{rows.map(item=><li key={item.id} className="rounded-lg bg-slate-50 p-2">
      <p>{directorCaseKindLabel(item.caseType)} · {labels[item.status]??'حالة التوصية غير واضحة'}</p>
      {item.status==='APPROVED_NOT_EXECUTED'&&item.officialDecision==='ORIGINAL_REJECTION'&&<div className="py-2">
        <p>{item.caseType==='UNIT_PROPOSAL_REJECTED'
          ?'قرار رفض المقترح محفوظ. التوصية لا تغيّره ولا تنشر وحدة، ولا يوجد مسار تنفيذ موثّق لهذا النوع داخل المكتب.'
          :'الرفض الأصلي محفوظ. إذا رغبت بإعادة النظر، قدّم طلبًا جديدًا من الخدمة المختصة وفق شروطها.'}</p>
        {item.caseType==='INSTALLMENT_REJECTED'&&item.planId&&
          <InRoomAction className="inline-block min-h-11 py-2 font-bold underline" href={'/dashboard?tab=payments&plan='+encodeURIComponent(item.planId)} label="مراجعة خطة التقسيط"/>}
        {item.caseType==='REOPEN_REJECTED'&&item.reopenScope&&
          <ReopenAppeal {...item.reopenScope} context="reconsideration" verifiedViewerId={viewerId}/>}
      </div>}
      {item.rejectionReason&&<p className="whitespace-pre-wrap break-words">سبب الرفض · {item.rejectionReason}</p>}
      {item.status==='EXECUTED'&&item.executedAt?<p>تاريخ القرار الرسمي · {new Date(item.executedAt).toLocaleString('ar')}</p>:
      <p>{item.officialDecision==='ORIGINAL_REJECTION'?'الرفض السابق ما زال القرار الرسمي لهذه القضية.':'القرار السابق تغيّر أو لم يعد متاحًا من هذا المكتب؛ راجع مساره الرسمي.'}</p>}
    </li>)}</ul>:<p>ما في توصية مسجّلة لقضاياك بعد.</p>}</div>}
    {nextCursor&&<button type="button" disabled={busy} onClick={()=>void load('',nextCursor)}
      className="min-h-11 rounded-lg border border-slate-300 px-3 font-semibold">
      عرض التوصيات الأقدم
    </button>}
  </section>
}
