'use client'
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react'

type Message={id:string;senderRole:'REVIEWER'|'STUDENT';body:string;createdAt:string}
const errorFor:Record<string,string>={
  DIRECTOR_BOOKING_CLOSED:'انتهى وقت المقابلة. يمكنك مراجعة نتيجة القضية من المكتب.',
  DIRECTOR_CASE_CHANGED:'تغيّرت القضية الرسمية، فتوقفت المحادثة.',
  DIRECTOR_TEXT_LIMIT:'بلغت المقابلة حدّ الرسائل النصية.',
  DIRECTOR_TEXT_RETRY:'صار تعارض لحظي. أعد إرسال نفس الرسالة؛ لا تتكرر إذا كانت وصلت.',
  DIRECTOR_MESSAGE_KEY_CONFLICT:'لم تتطابق الرسالة مع الطلب السابق. اكتب رسالة جديدة.',
}

export function DirectorInterviewChat({bookingId}:{bookingId:string}){
  const [data,setData]=useState<{messages:Message[];viewer:string}|null>(null)
  const [draft,writeDraft]=useState('')
  const [problem,setProblem]=useState('')
  const [sending,setSending]=useState(false)
  const [closed,setClosed]=useState(false)
  const readRef=useRef<AbortController|null>(null)
  const writeRef=useRef<AbortController|null>(null)
  const retry=useRef<{body:string;key:string}|null>(null)
  const url='/api/campus/director/interview?booking='+encodeURIComponent(bookingId)
  const request=useCallback(async(controller:AbortController,payload?:{body:string;messageKey:string})=>{
    try{
      const response=await fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal,...(payload?{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),
      }:{})})
      const record=await response.json()
      if(controller.signal.aborted)return false
      if(!response.ok||!Array.isArray(record.messages)){
        if(response.status===404||record.code==='DIRECTOR_BOOKING_CLOSED'||record.code==='DIRECTOR_CASE_CHANGED'){
          setClosed(true);setData(null)
        }
        if(response.status===404||response.status===401||response.status===403||response.status===415)setData(null)
        setProblem(errorFor[record?.code]??'تعذّر التحقق من خدمة الكتابة الآن.')
        return false
      }
      setProblem('')
      setData({messages:record.messages,viewer:record.viewer})
      return true
    }catch{
      if(!controller.signal.aborted)setProblem('انقطع الاتصال. أعد المحاولة للتأكد من وصول الرسالة.')
      return false
    }
  },[url])
  useEffect(()=>{
    if(closed)return
    const refresh=()=>{
      if(document.hidden||readRef.current||writeRef.current)return
      const c=new AbortController()
      readRef.current=c
      void request(c).finally(()=>{if(readRef.current===c)readRef.current=null})
    }
    const start=window.setTimeout(refresh,0)
    const timer=window.setInterval(refresh,12_000)
    window.addEventListener('online',refresh)
    return ()=>{
      window.clearTimeout(start);window.clearInterval(timer)
      window.removeEventListener('online',refresh)
      readRef.current?.abort();readRef.current=null
      writeRef.current?.abort();writeRef.current=null
    }
  },[closed,request])
  const submit=async(event:FormEvent)=>{
    event.preventDefault()
    const body=draft.trim()
    if(!body||closed||!data||writeRef.current)return
    if(!retry.current||retry.current.body!==body)retry.current={body,key:crypto.randomUUID()}
    readRef.current?.abort()
    const c=new AbortController()
    writeRef.current=c
    setSending(true)
    try{
      if(await request(c,{body,messageKey:retry.current.key})){
        writeDraft('');retry.current=null
      }
    }finally{
      if(writeRef.current===c){writeRef.current=null;setSending(false)}
    }
  }
  return <section className="space-y-3 rounded-xl border border-teal-900/20 bg-white p-4" aria-label="المقابلة الكتابية الخاصة">
    <h3 className="font-black">كتابة · مقابلة خاصة</h3>
    <p>هنا تكتب لمراجع المكتب المخوّل. لا تشتغل الكاميرا أو الميكروفون، ولا تُرسل المحادثة لمزوّد ذكاء.</p>
    {problem&&<p role="alert" className="text-red-900">{problem}</p>}
    {data&&<ol aria-live="polite" className="max-h-72 space-y-2 overflow-y-auto">
      {data.messages.map(item=><li key={item.id} className={'rounded-lg p-3 '+(item.senderRole===data.viewer?'bg-teal-50':'bg-slate-100')}>
        <span className="text-xs font-bold">{item.senderRole===data.viewer?'أنت':item.senderRole==='STUDENT'?'صاحب القضية':'مراجع المكتب'}</span>
        <p className="whitespace-pre-wrap break-words">{item.body}</p>
      </li>)}
    </ol>}
    {!closed&&<form className="space-y-2" onSubmit={submit}>
      <label className="block">رسالتك
        <textarea value={draft} disabled={!data||sending} maxLength={900}
          onChange={e=>writeDraft(e.target.value)} rows={3} className="block w-full rounded-lg border border-slate-300 p-2"/>
      </label>
      <button disabled={!data||sending||!draft.trim()} className="min-h-11 rounded-lg bg-teal-800 px-4 text-white disabled:opacity-50">أرسل</button>
    </form>}
  </section>
}
