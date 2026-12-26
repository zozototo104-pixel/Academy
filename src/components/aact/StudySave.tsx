'use client'
import {unitSection} from "@/lib/reading-mark"
import {useCallback,useEffect,useRef,useState} from 'react'
import type {SavedWork} from '@/lib/private-study-work'

export type {SavedWork}
type Destination = {url:string} | {kind:string;id:string}
type Props = {onSaved?:(saved:SavedWork)=>void; initial:SavedWork; value:string; target:Destination; label:string}

// Mount one queue per scope. Never let a slow response replace newer typing.
export function StudySave({initial,value,target,label,onSaved}:Props){
  const [status,report]=useState<'idle'|'pending'|'saved'|'error'|'conflict'>('idle')
  const [confirmed,confirmValue]=useState(initial.value)
  const acknowledged=useRef(onSaved)
  const saved=useRef(initial)
  const pending=useRef<string|null>(null)
  const busy=useRef(false)
  const destination=useRef(target)
  const flush=useCallback(async function send(){
    if(busy.current || pending.current===null)return
    const next={...saved.current,value:pending.current}
    const to=destination.current
    busy.current=true
    try{
      const res=await ('url' in to
        ? fetch(to.url,{method:'PUT',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify(next)})
        : fetch('/api/campus/library',{method:'POST',keepalive:true,body:new URLSearchParams({...to,action:'read',reader:'1',bookmark:JSON.stringify(next)})}))
      if(res.status===409){report('conflict');return}
      if(!res.ok || (await res.json()).revision!==next.revision+1)throw Error()
      saved.current={...next,revision:next.revision+1}
      confirmValue(next.value)
      acknowledged.current?.(saved.current)
      if(pending.current===next.value){pending.current=null;report('saved')}
    }catch{report('error');return}
    finally{busy.current=false}
    if(pending.current!==null)void send()
  },[])
  useEffect(()=>{
    if(value===saved.current.value && !busy.current){pending.current=null;return}
    pending.current=value
    const timer=setTimeout(()=>{report('pending');void flush()},450)
    return ()=>clearTimeout(timer)
  },[value,flush])
  useEffect(()=>{
    const save=()=>{void flush()}
    window.addEventListener('pagehide',save)
    return ()=>{window.removeEventListener('pagehide',save);save()}
  },[flush])
  return <div role="status" className="text-xs leading-6">
    {status==='conflict'?'تغيّر السجل. لم نحفظ فوق النسخة الأحدث. انسخ عملك قبل إعادة الفتح.':
      status==='error'?<button type="button" className="min-h-11 underline" onClick={()=>void flush()}>لم يُحفظ بعد · إعادة المحاولة</button>:
      status==='pending'||confirmed!==value?'جارٍ الحفظ…':status==='saved'?'حُفظ '+label+' في حسابك':null}
  </div>
}

export function DraftSave({row,text,onSaved}:{onSaved?:Props["onSaved"];row:{id:string;programId:string;draft?:SavedWork};text:string}){
  if(!row.draft)return null
  const params=new URLSearchParams({programId:row.programId,assignmentId:row.id})
  return <StudySave onSaved={onSaved} key={row.draft.scope} initial={row.draft} value={text} target={{url:'/api/assignments?'+params}} label="نص المسودة"/>
}

export function UnitPosition({id,bookmark,count}:{id:string;bookmark:SavedWork;count:number}){
  const [page,change]=useState(unitSection(bookmark.value,count))
  return <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
    <button type="button" className="min-h-11 rounded-lg bg-teal-800 px-3 text-white"
      onClick={()=>document.getElementById('unit-part-'+page)?.scrollIntoView({block:'center'})}>متابعة القسم {page+1}</button>
    <select aria-label="حفظ موضع القراءة" value={page} onChange={e=>change(Number(e.target.value))} className="min-h-11 rounded-lg border p-2">
      {Array.from({length:count},(_,i)=><option key={i} value={i}>حفظ عند القسم {i+1}</option>)}
    </select>
    <StudySave initial={{...bookmark,value:bookmark.value||"0"}} value={String(page)} target={{url:'/api/unit?id='+encodeURIComponent(id)}} label="موضع القراءة"/>
  </div>
}
