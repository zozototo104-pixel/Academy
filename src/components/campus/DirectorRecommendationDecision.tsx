'use client'

import {InRoomAction} from './CampusService'
import {useRef,useState} from 'react'
const labels:Record<string,string>={
  EXECUTED:'منفّذة بقرار رسمي',DIRECTOR_REASON_REQUIRED:'اكتب سبب الرفض لصاحب القضية.',
  DIRECTOR_EVIDENCE_REQUIRED:'تغيّر الإثبات أو لم يصدر قرار رسمي مطابق. أعد التحقق.',
  PENDING:'بانتظار قرارك',APPROVED_NOT_EXECUTED:'معتمدة ولم تُنفّذ',REJECTED:'مرفوضة',
  DIRECTOR_CASE_CHANGED:'تغيّر القرار الرسمي. لم تُحسم التوصية.',
  DIRECTOR_RECOMMENDATION_ALREADY_DECIDED:'حُسمت من جلسة أخرى. حدّث الصفحة.',
  DIRECTOR_RECOMMENDATION_CHANGED_RETRY:'تغيّرت التوصية أثناء العمل. حدّث الصفحة.',
}

export function DirectorRecommendationDecision({id,initial,onDecision,caseType}:{caseType:string;id:string;initial:string;onDecision?:()=>void}){
  const [state,setState]=useState(initial)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [reason,setReason]=useState('')
  const [proof,setProof]=useState<{ref:string;at:string}|null>(null)
  const pending=useRef(false)
  const proofSupported=caseType==='REOPEN_REJECTED'||caseType==='INSTALLMENT_REJECTED'
  const decide=async(action:'approve'|'reject'|'lookup'|'verify')=>{
    if(pending.current||(!proofSupported&&(action==='lookup'||action==='verify')))return
    pending.current=true
    setBusy(true);setError('')
    try{
      if(action==='lookup'){
        setProof(null)
        const check=await fetch('/api/campus/director/recommendations?proof=1&id='+encodeURIComponent(id),{cache:'no-store'})
        if(!check.ok){setError('تعذّر التحقق من السجل الرسمي. أعد المحاولة.');return}
        const {evidence}=await check.json()
        if(!evidence)setError('لم نجد قرار موافقة رسميًا جديدًا مطابقًا بعد الاعتماد. يجب البتّ في طلب إعادة النظر من الخدمة المختصة أولًا.')
        else setProof(evidence)
        return
      }
      const response=await fetch('/api/campus/director/recommendations',{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id,action,reason:action==='reject'?reason:undefined,ref:proof?.ref}),
      })
      const body=await response.json()
      if(response.ok && ['APPROVED_NOT_EXECUTED','REJECTED','EXECUTED'].includes(body.code)){setState(body.code);onDecision?.()}
      else setError(labels[body?.code]??'تعذّر تسجيل القرار. حدّث الصفحة وحاول مجددًا.')
    }catch{setError('انقطع الاتصال. حدّث الصفحة للتحقق من النتيجة قبل المحاولة.')}
    finally{pending.current=false;setBusy(false)}
  }
  const button='min-h-11 rounded-lg px-4 py-2 font-bold disabled:opacity-50'
  return <section className="space-y-3 border-t border-slate-200 pt-4">
    <p role="status" className="font-bold">{labels[state]??'الحالة غير متاحة'}</p>
    {error&&<p role="alert" className="text-red-800">{error}</p>}
    <p>الموافقة هنا على التوصية فقط. لا تُفتح محاولة ولا يتغير قرار أكاديمي أو مالي تلقائيًا.</p>
    {state==='APPROVED_NOT_EXECUTED'&&!proofSupported&&<p>الاعتماد لا يغيّر القرار الرسمي. لا يوجد مسار موثّق لإثبات التنفيذ لهذا النوع.</p>}
    {state==='APPROVED_NOT_EXECUTED'&&proofSupported&&<div className="space-y-2">
      <InRoomAction href={caseType==='REOPEN_REJECTED'?'/admin?tab=grading-review':'/admin?tab=finance'} label="فتح طلبات إعادة النظر الرسمية" className="block min-h-11 py-2 font-bold underline"/>
      <button type="button" className={button+' bg-slate-800 text-white'} disabled={busy} onClick={()=>void decide('lookup')}>تحقّق من قرار إعادة النظر الرسمي</button>
      {proof&&<div className="break-words rounded-xl bg-teal-50 p-3">
        <p>قرار الموافقة الجديد · {new Date(proof.at).toLocaleString('ar')} · <bdi>{proof.ref}</bdi></p>
        <button type="button" disabled={busy} className={button+' bg-teal-800 text-white'} onClick={()=>void decide('verify')}>أؤكد مطابقة القرار للتوصية وأوثّق التنفيذ</button>
      </div>}
    </div>}
    {state==='PENDING'&&<div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className={button+' bg-teal-800 text-white'} onClick={()=>void decide('approve')}>اعتمد التوصية فقط</button>
      <label className="w-full">سبب الرفض لصاحب القضية عند الرفض
        <textarea className="block w-full rounded-lg border p-2" value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000}/>
      </label>
      <button type="button" disabled={busy||!reason.trim()} className={button+' border border-red-800 text-red-900'} onClick={()=>void decide('reject')}>ارفض التوصية</button>
    </div>}
  </section>
}
