"use client"
import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import type { ceremony } from './graduation-scene'
import { processional } from './graduation-audio'

type Invitation={name:string;program:string;appointment:string;href:string}
const path='/api/campus/graduation'
const button='inline-block select-none rounded-full bg-[#f2ce82] px-5 py-3 text-base font-bold text-[#101e37] shadow disabled:opacity-60'
export function Invitations(){
  const [events,set]=useState<Invitation[]>([])
  useEffect(()=>{
    const abort=new AbortController()
    void fetch(path,{cache:'no-store',signal:abort.signal}).then(r=>r.ok?r.json():null)
      .then(value=>{if(value?.events&&!abort.signal.aborted)set(value.events)}).catch(()=>{})
    return ()=>abort.abort()
  },[])
  return events.map(e=><a className={button} href={e.href} key={e.href}>حفل تخرّجي · {e.program} · {e.appointment}</a>)
}
export function Graduation({id}:{id:string}){
  const [event,set]=useState<Invitation>()
  const [error,report]=useState('')
  const endpoint=path+'?id='+encodeURIComponent(id)
  useEffect(()=>{
    const abort=new AbortController()
    async function open(){
      try{
        const response=await fetch(endpoint,{cache:'no-store',signal:abort.signal})
        if(response.status===401){report('سجّل الدخول بحساب الطالب صاحب الدعوة ثم ارجع إلى هذه الصفحة.');return}
        if(response.status===404){report('لا توجد شهادة تخرّج سارية لهذا الحساب تطابق الدعوة.');return}
        if(!response.ok)throw Error()
        const value=await response.json()
        if(!abort.signal.aborted)set(value.events[0])
      }catch{if(!abort.signal.aborted)report('تعذّر فتح الحفل الآن. تحقّق من الاتصال وأعد المحاولة.')}
    }
    void open()
    const restore=(e:PageTransitionEvent)=>{if(e.persisted)window.location.reload()}
    window.addEventListener('pageshow',restore)
    return ()=>{abort.abort();window.removeEventListener('pageshow',restore)}
  },[endpoint])
  return <main dir="rtl" className="grid min-h-dvh place-items-center bg-[#080f22] p-3 text-center text-white">
    {event?<Reception event={event} endpoint={endpoint}/>:<section className="space-y-5">
      <p role="status">{error||'جارٍ التحقّق من دعوة التخرّج…'}</p>
      {error&&<><a className={button} href="/login" target="_blank" rel="noopener noreferrer">تسجيل الدخول</a>{' '}
        <button className={button} onClick={()=>window.location.reload()}>إعادة المحاولة</button></>}
    </section>}
  </main>
}

function Reception({event,endpoint}:{event:Invitation;endpoint:string}){
  const canvas=useRef<HTMLCanvasElement>(null)
  const stage=useRef<ReturnType<typeof ceremony>|null>(null)
  const music=useRef<ReturnType<typeof processional>|null>(null)
  const [sound,listen]=useState(false)
  const [simple,fallback]=useState(false)
  const [close,near]=useState(false)
  const [phase,set]=useState<'entry'|'walk'|'check'|'pose'|'end'>('entry')
  const [photo,save]=useState('')
  const [error,report]=useState('')
  function audio(){
    if(music.current){music.current.stop();music.current=null;listen(false);return}
    try{music.current=processional();listen(true)}catch{report('الصوت غير متاح على هذا الجهاز. يمكنك متابعة الحفل.')}
  }
  useEffect(()=>{
    let active=true
    const fail=()=>{if(active)fallback(true)}
    const el=canvas.current!
    el.addEventListener('webglcontextlost',fail)
    void import('./graduation-scene').then(({ceremony})=>{
      if(active)stage.current=ceremony(el,event.name,event.program,near,fail)
    }).catch(fail)
    const stop=()=>{stage.current?.move(0)}
    window.addEventListener('blur',stop)
    return ()=>{
      active=false;el.removeEventListener('webglcontextlost',fail);window.removeEventListener('blur',stop)
      stage.current?.dispose();stage.current=null;music.current?.stop();music.current=null
    }
  },[event])
  useEffect(()=>{
    if(phase!=='walk')return
    const drive=(e:KeyboardEvent)=>{
      if(['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault();stage.current?.move(e.type==='keyup'?0:e.key==='ArrowUp'?1:-1)
      }
    }
    window.addEventListener('keydown',drive);window.addEventListener('keyup',drive)
    return ()=>{window.removeEventListener('keydown',drive);window.removeEventListener('keyup',drive)}
  },[phase])
  async function receive(){
    if(phase!=='walk'||(!close&&!simple))return
    stage.current?.move(0);set('check');report('')
    try{
      const r=await fetch(endpoint,{method:'POST',cache:'no-store'})
      if(!r.ok)throw Error()
      const current=(await r.json()).events[0]
      if(event.program!==current.program||event.name!==current.name)throw Error()
      try{music.current?.cheer()}catch{report('تعذّر تشغيل الهتاف.')}
      if(!simple&&stage.current){
        set('pose')
        stage.current.pose(url=>{save(url);set('end')})
      }else set('end')
    }catch{report('تعذّر تأكيد الشهادة. راجع تسجيل الدخول وصلاحية الشهادة ثم أعد المحاولة.');set('walk')}
  }
  const done=phase==='end'||(simple&&phase==='pose')
  return <section className="w-full max-w-5xl space-y-3">
    <header className="space-y-1">
      <p className="text-sm text-amber-200">✦ حفل التخرّج الافتراضي ✦</p>
      <h1 className="text-2xl font-bold">{event.name}</h1>
      <p>{event.program}</p>
      {phase==='entry'&&<p className="text-sm text-amber-100">{event.appointment}</p>}
    </header>
    <div className="overflow-hidden rounded-2xl border border-amber-300/40 bg-[#10233f]">
      <canvas ref={canvas} className={simple||done?'hidden':'block w-full'} style={{height:'min(53dvh,540px)'}} aria-label="ممر التخرّج والدرج ولجنة تسليم الشهادة"/>
      {simple&&!done&&<p className="p-4">العرض ثلاثي الأبعاد غير متاح. يمكنك الاستلام مباشرةً من هنا.</p>}
      {done&&photo&&<a href={photo} download="graduation.jpg" className="block"><Image unoptimized width={1500} height={1000} alt="صورتك التذكارية مع لجنة التخرّج" className="mx-auto max-h-[52dvh] w-full object-contain" src={photo}/></a>}
    </div>
    <div aria-live="polite" className="space-y-2">
      {phase==='entry'&&<><p className="text-sm">الحضور شخصيات افتراضية. صورتك من المشهد تُحفظ على جهازك فقط.</p>
        <button className={button} onClick={()=>{audio();set('walk')}}>بدء الحفل بالموسيقى</button>{' '}
        <button className="p-2 underline" onClick={()=>set('walk')}>بدء بصمت</button></>}
      {phase==='walk'&&(simple||close?<button className={button} onClick={receive}>استلام الشهادة</button>:<>
        <p>اضغط مطوّلًا للتقدّم نحو اللجنة أو استخدم سهم الأعلى</p>
        <button className={button+' touch-none'} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);stage.current?.move(1)}}
          onLostPointerCapture={()=>stage.current?.move(0)} onKeyDown={e=>{if(['Enter',' '].includes(e.key))stage.current?.move(1)}} onKeyUp={()=>stage.current?.move(0)} onBlur={()=>stage.current?.move(0)}>↑ تقدّم إلى المنصة</button>
      </>)}
      {phase==='check'&&<p>جارٍ التحقّق من الشهادة…</p>}
      {phase==='pose'&&!simple&&<p>ابتسم للصورة التذكارية مع اللجنة!</p>}
      {done&&<>
        <h2 className="text-2xl font-black text-amber-200">تم تخرّجك من برنامج «{event.program}» وإصدار الشهادة الخاصة بك. ألف مبروك!</h2>
        <a className={button} href="/dashboard?tab=certs">فتح شهاداتي</a>{' '}
        {photo?<a href={photo} download="graduation.jpg" className={button}>تحميل الصورة التذكارية</a>:<p>تعذّر حفظ الصورة. يمكنك إعادة الحفل على جهاز يدعم العرض ثلاثي الأبعاد.</p>}
        <button className="p-2 underline" onClick={()=>window.location.reload()}>إعادة الحفل</button>
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <footer className="flex justify-center gap-5 text-sm">
      {phase!=='entry'&&<button onClick={audio}>{sound?'كتم الصوت':'تشغيل الموسيقى'}</button>}
      <a href="/campus">العودة إلى المقر</a>
    </footer>
  </section>
}
