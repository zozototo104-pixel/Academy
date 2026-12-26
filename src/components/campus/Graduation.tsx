"use client"
import { InRoomAction } from "./CampusService";
import dynamic from 'next/dynamic'
import type { CertificateData } from '../aact/CertificateDialog'
import Image from 'next/image'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ceremony } from './graduation-scene'
import { processional } from './graduation-audio'

const CertificateDialog = dynamic(() => import('../aact/CertificateDialog').then(m => m.CertificateDialog), {
  loading: () => <p role="status">جارٍ فتح الشهادة…</p>,
})

export function CeremonyCertificate({id}:{id:string}) {
  // A body-level portal would be inert behind the native hall dialog.
  const [container,setContainer]=useState<HTMLDialogElement|null>(null)
  const [selected,select]=useState<CertificateData|null>(null)
  const [loading,busy]=useState(false)
  const [error,report]=useState('')
  async function view() {
    busy(true)
    report('')
    try {
      const res=await fetch('/api/certificates',{cache:'no-store'})
      if(!res.ok) throw Error()
      const {certificates}:{certificates:CertificateData[]}=await res.json()
      const own=certificates.find(c=>c.id===id && c.type==='PROGRAM_COMPLETION')
      if(own) select(own)
      else report('لم تظهر شهادة هذا الحفل ضمن شهادات الحساب السارية. راجع مكتب الشهادات.')
    } catch {
      report('تعذّر تحميل الشهادة. تحقّق من الاتصال وأعد المحاولة.')
    } finally { busy(false) }
  }
  return <>
    <button className={button} disabled={loading} onClick={event=>{setContainer(event.currentTarget.closest("dialog"));void view()}}>{loading?'جارٍ التحقق…':'عرض شهادة التخرّج'}</button>
    {error && <p role="alert">{error}</p>}
    {selected && <CertificateDialog portalContainer={container} certificate={selected} open onClose={()=>select(null)}/>}
  </>
}

type Invitation={certificateId:string;programId?:string;started:boolean;completed:boolean;name:string;program:string;appointment:string;href:string}
const path='/api/campus/graduation'
const button='inline-block select-none rounded-full bg-[#f2ce82] px-5 py-3 text-base font-bold text-[#101e37] shadow disabled:opacity-60'
export function Invitations({standalone=false,programId}:{standalone?:boolean;programId?:string}){
  const [revision,refresh]=useState(0)
  const [events,set]=useState<Omit<Invitation,'name'>[]>([])
  const [status,update]=useState('loading')
  useEffect(()=>{
    const abort=new AbortController()
    async function load(){
      try{
        const r=await fetch(path,{cache:'no-store',signal:abort.signal})
        if(abort.signal.aborted)return
        if(r.status===401){update('login');return}
        if(r.status===403){update('restricted');return}
        if(!r.ok)throw Error()
        const value=await r.json()
        if(!abort.signal.aborted){set(value.events);update(value.pendingReview&&!value.events.length?'review':'ready')}
      }catch{if(!abort.signal.aborted)update('error')}
    }
    void load()
    return ()=>abort.abort()
  },[revision])
  if(status==='restricted')return <p>الدعوات متاحة لحساب الطالب النشط المؤكّد البريد. راجع حالة حسابك مع الدعم.</p>
  if(status==='review')return <p>يوجد سجل تخرّج بانتظار التحقق من الاستحقاق. راجع <InRoomAction className="underline" href="/dashboard?tab=certs" label="شهاداتي"/> قبل دخول الحفل.</p>

  if(status==='loading')return <p role="status">جارٍ البحث عن دعواتك…</p>
  if(status==='login')return <>
    <p>سجّل الدخول بحساب الخريج ثم ارجع واضغط «عرض دعواتي».</p>
    <InRoomAction className={button} href="/login" label="تسجيل الدخول"/>
    <button className="underline" onClick={()=>window.location.reload()}>عرض دعواتي</button>
  </>
  if(status==='error')return <button className={button} onClick={()=>{update("loading");refresh(n=>n+1)}}>تعذّر جلب الدعوات · أعد المحاولة</button>
  if(!events.length)return standalone?<p>لم نجد شهادة إتمام سارية مرتبطة بحسابك. إذا كنت خرّيجًا، راجع مكتب الشهادات لربط سجلك القديم.</p>:null
  const matching=programId?events.filter(e=>e.programId===programId):events
  if(!matching.length)return <p>لا تظهر دعوة مرتبطة بهذا البرنامج. <InRoomAction className="underline" href="/campus/graduation" label="مراجعة دعوات الحساب والشهادات القديمة"/></p>
  return matching.map(e=>{
    const label=e.completed?'استعادة صورة التخرّج':(e.started?'استكمال حفل تخرّجي':'حفل تخرّجي')+' · '+e.program+' · '+e.appointment
    return <div key={e.href} className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/40 p-3">
      {standalone&&<p className="w-full font-bold">{e.program}</p>}
      {standalone&&<CeremonyCertificate key={e.certificateId} id={e.certificateId}/>}
      {standalone&&!e.completed&&<p className="w-full text-sm">عرض الشهادة وتنزيلها متاحان دون بدء الحفل أو تسجيل استلامها فيه.</p>}
      {e.completed&&<p>اكتمل حفل تخرّجك · {e.program} · تم الاستلام</p>}
      {standalone?<a className={button} href={e.href}>{label}</a>:<InRoomAction className={button} href={e.href} label={label} onReturn={()=>{update("loading");refresh(n=>n+1)}}/>}
    </div>
  })
}
// Close the existing same-origin service window without navigating its parent.
function BackToCampus(){
  return <a href="/campus" onClick={e=>{
    if(window.parent===window)return
    e.preventDefault()
    const dialog=window.frameElement?.closest('dialog[data-campus-window="service"]')
    if(dialog)dialog.dispatchEvent(new Event('cancel',{cancelable:true}))
    else window.location.replace('/campus/graduation')
  }}>العودة إلى المقر</a>
}

export function Graduation({id}:{id:string}){
  const [login,requireLogin]=useState(false)
  const [event,set]=useState<Invitation>()
  const [error,report]=useState('')
  const endpoint=path+'?id='+encodeURIComponent(id)
  useEffect(()=>{
    const abort=new AbortController()
    async function open(){
      try{
        const response=await fetch(endpoint,{cache:'no-store',signal:abort.signal})
        if(response.status===410){
          const photo=await fetch(endpoint+'&photo=1',{cache:'no-store',signal:abort.signal})
          if(!photo.ok)throw Error()
          const data=await photo.json()
          if(!data.events?.[0]?.completed)throw Error()
          if(!abort.signal.aborted)set(data.events[0])
          return
        }
        if(abort.signal.aborted)return
        if(response.status===403){report('هذه الدعوة تتطلب حساب طالب نشطًا ومؤكّد البريد. راجع حالة الحساب مع الدعم.');return}
        if(response.status===401){requireLogin(true);report('سجّل الدخول بحساب الطالب صاحب الدعوة ثم ارجع إلى هذه الصفحة.');return}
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
    {event?<Reception id={id} key={endpoint} event={event} endpoint={endpoint}/>:<section className="space-y-5">
      <p role="status">{error||'جارٍ التحقّق من دعوة التخرّج…'}</p>
      {error&&<>{login&&<InRoomAction className={button} href="/login" label="تسجيل الدخول"/>}{' '}
        <button className={button} onClick={()=>window.location.reload()}>إعادة المحاولة</button> <BackToCampus/></>}
    </section>}
  </main>
}

// Recreate a keepsake locally when the 3D scene cannot render. No upload.
function keepsake(event:Invitation){
  const canvas=document.createElement('canvas')
  canvas.width=1500;canvas.height=1000
  const ctx=canvas.getContext('2d')
  if(!ctx)return ''
  const wash=ctx.createLinearGradient(0,0,1500,1000)
  wash.addColorStop(0,'#0c172d');wash.addColorStop(1,'#105756')
  ctx.fillStyle=wash;ctx.fillRect(0,0,1500,1000)
  ctx.strokeStyle='#eac580';ctx.lineWidth=3
  ctx.strokeRect(55,55,1390,890);ctx.strokeRect(68,68,1364,864)
  ctx.direction='rtl';ctx.textAlign='center'
  const line=(text:string,y:number,size:number,color='#f1d496')=>{
    ctx.fillStyle=color;ctx.font='bold '+size+'px Cairo, sans-serif';ctx.fillText(text,750,y,1250)
  }
  line('AACT  ACADEMY',210,46)
  line('✦   ذكرى التخرّج   ✦',375,78)
  line(event.name,545,88,'#fff')
  line(event.program,680,58,'#fff')
  line('ألف مبروك التخرّج',850,45)
  return canvas.toDataURL('image/jpeg',.94)
}

function Reception({event,endpoint,id}:{id:string;event:Invitation;endpoint:string}){
  const canvas=useRef<HTMLCanvasElement>(null)
  const stage=useRef<ReturnType<typeof ceremony>|null>(null)
  const music=useRef<ReturnType<typeof processional>|null>(null)
  const [sound,listen]=useState(false)
  const [simple,fallback]=useState(false)
  const [close,near]=useState(false)
  const writing=useRef(false)
  const [ticket]=useState(()=>crypto.randomUUID())
  const [phase,set]=useState<'entry'|'joining'|'walk'|'check'|'pose'|'end'>(event.completed?'pose':'entry')
  const [snapshot,save]=useState('')
  const [error,report]=useState('')
  const showStage=phase!=='entry'&&phase!=='joining'&&phase!=='end'&&!simple
  const [stageLoaded,markLoaded]=useState(false)
  function audio(){
    if(music.current){music.current.stop();music.current=null;listen(false);return}
    try{music.current=processional();listen(true)}catch{report('الصوت غير متاح على هذا الجهاز. يمكنك متابعة الحفل.')}
  }
  useEffect(()=>{
    // Keep the invitation responsive until entry is confirmed.
    if(!showStage)return
    let active=true
    const fail=()=>{if(active)fallback(true)}
    const el=canvas.current!
    el.addEventListener('webglcontextlost',fail)
    void import('./graduation-scene').then(({ceremony})=>{
      if(active)stage.current=ceremony(el,event.name,event.program,near,fail,event.completed?url=>{
        if(active){save(url);set('end')}
      }:undefined)
      if(active)markLoaded(true)
    }).catch(fail)
    const stop=()=>{stage.current?.move(0)}
    window.addEventListener('blur',stop)
    return ()=>{
      active=false;el.removeEventListener('webglcontextlost',fail);window.removeEventListener('blur',stop)
      stage.current?.dispose();stage.current=null
    }
  },[event,showStage])
  useEffect(()=>()=>{music.current?.stop();music.current=null},[])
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
  const present=phase==='walk'||phase==='check'
  useEffect(()=>{
    if(!present)return
    const abort=new AbortController()
    const leave=()=>{void fetch(endpoint+'&action=leave',{method:'POST',headers:{'x-campus-ticket':ticket},keepalive:true}).catch(()=>{})}
    window.addEventListener('pagehide',leave)
    const beat=setInterval(async()=>{
      try{
        const r=await fetch(endpoint+'&action=renew',{method:'POST',headers:{'x-campus-ticket':ticket},signal:abort.signal})
        if(!writing.current && !abort.signal.aborted && [401,403,409,410].includes(r.status))window.location.reload()
      }catch{/* The server still enforces expiry at receipt. */}
    },20000)
    return ()=>{clearInterval(beat);abort.abort();window.removeEventListener('pagehide',leave)}
  },[endpoint,ticket,present])
  async function enter(play:boolean){
    if(writing.current||phase!=='entry')return
    writing.current=true
    set('joining');report('')
    if(play)audio()
    try{
      const r=await fetch(endpoint+'&action=enter',{method:'POST',headers:{'x-campus-ticket':ticket},cache:'no-store'})
      if([401,403,404,410].includes(r.status)){window.location.reload();return}
      if(!r.ok)throw Error(r.status===409?'busy':'')
      set('walk')
    }catch(e){
      music.current?.stop();music.current=null;listen(false)
      report(e instanceof Error&&e.message==='busy'?'الحفل مفتوح في نافذة أخرى. أغلقها ثم أعد المحاولة خلال دقيقة.':'تعذّر دخول الحفل. تحقق من حسابك وأعد المحاولة.')
      set('entry')
    }finally{writing.current=false}
  }
  async function receive(){
    if(writing.current||phase!=='walk'||(!close&&!simple))return
    writing.current=true
    stage.current?.move(0);set('check');report('')
    try{
      // A lost response may follow a committed receipt. Re-read the authorized
      // photo record first. Never replay a write automatically.
      let current:Invitation|undefined
      try{
        const r=await fetch(endpoint+'&action=receive',{method:'POST',headers:{'x-campus-ticket':ticket},cache:'no-store'})
        if(r.ok)current=(await r.json()).events[0]
        else if([401,403,404,409,410].includes(r.status)){window.location.reload();return}
      }catch{/* Resolve an ambiguous commit below. */}
      if(!current?.completed){
        const check=await fetch(endpoint+'&photo=1',{cache:'no-store'})
        if(check.ok)current=(await check.json()).events[0]
      }
      if(!current?.completed||current.certificateId!==id||event.program!==current.program||event.name!==current.name)throw Error()
      try{music.current?.cheer()}catch{report('تعذّر تشغيل الهتاف.')}
      if(!simple&&stage.current){
        set('pose')
        stage.current.pose(url=>{save(url);set('end')})
      }else set('end')
    }catch{report('لم يتأكد الاستلام. أعد المحاولة عند عودة الاتصال. لن يتكرر الاستلام.');set('walk')}
    finally{writing.current=false}
  }
  const done=phase==='end'||(simple&&phase==='pose')
  const photo=useMemo(()=>{
    if(snapshot||!done||!simple)return snapshot
    try{return keepsake(event)}catch{return ''}
  },[done,simple,snapshot,event])
  return <section className="w-full max-w-5xl space-y-3">
    {event.completed&&<p>سبق أن أكملت الحفل. نستعيد الصورة التذكارية فقط دون تكرار الاستلام.</p>}
    <header className="space-y-1">
      <p className="text-sm text-amber-200">✦ حفل التخرّج الافتراضي ✦</p>
      <h1 className="text-2xl font-bold">{event.name}</h1>
      <p>{event.program}</p>
      {phase==='entry'&&<p className="text-sm text-amber-100">{event.appointment}</p>}
    </header>
    <div className="overflow-hidden rounded-2xl border border-amber-300/40 bg-[#10233f]">
      <canvas ref={canvas} className={!showStage?'hidden':'block w-full'} style={{height:'min(53dvh,540px)'}} aria-label="ممر التخرّج والدرج ولجنة تسليم الشهادة"/>
      {simple&&!done&&<p className="p-4">العرض ثلاثي الأبعاد غير متاح. يمكنك الاستلام مباشرةً من هنا.</p>}
      {done&&photo&&<a href={photo} download="graduation.jpg" className="block"><Image unoptimized width={1500} height={1000} alt="صورتك التذكارية مع لجنة التخرّج" className="mx-auto max-h-[52dvh] w-full object-contain" src={photo}/></a>}
    </div>
    <div aria-live="polite" className="space-y-2">
      {phase==='joining'&&<p>جارٍ تأكيد الدخول…</p>}
      {phase==='entry'&&<><p className="font-bold text-amber-200">{event.started?'استكمل حفلك السابق. ':''}حفل واحد لكل شهادة. احفظ الصورة قبل مغادرة شاشة التهنئة.</p><p className="text-sm">الحضور شخصيات افتراضية. صورتك من المشهد تُحفظ على جهازك فقط.</p>
        <button className={button} onClick={()=>void enter(true)}>بدء الحفل بالموسيقى</button>{' '}
        <button className="p-2 underline" onClick={()=>void enter(false)}>بدء بصمت</button></>}
      {phase==='walk'&&!simple&&!stageLoaded&&<p role="status">جارٍ تجهيز ممر التخرّج…</p>}
      {phase==='walk'&&(simple||stageLoaded)&&(simple||close?<button className={button} onClick={receive}>استلام الشهادة</button>:<>
        <p>اضغط مطوّلًا للتقدّم نحو اللجنة أو استخدم سهم الأعلى</p>
        <button className={button+' touch-none'} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);stage.current?.move(1)}}
          onLostPointerCapture={()=>stage.current?.move(0)} onKeyDown={e=>{if(['Enter',' '].includes(e.key))stage.current?.move(1)}} onKeyUp={()=>stage.current?.move(0)} onBlur={()=>stage.current?.move(0)}>↑ تقدّم إلى المنصة</button>
      </>)}
      {phase==='check'&&<p>جارٍ التحقّق من الشهادة…</p>}
      {phase==='pose'&&!simple&&<p>ابتسم للصورة التذكارية مع اللجنة!</p>}
      {done&&<>
        <h2 className="text-2xl font-black text-amber-200">استلمت شهادة برنامج «{event.program}». ألف مبروك!</h2>
        <CeremonyCertificate id={id}/>{' '}
        {photo?<a href={photo} download="graduation.jpg" className={button}>{simple?'تحميل بطاقة التخرّج التذكارية':'تحميل الصورة التذكارية'}</a>:<p>تعذّر حفظ الصورة، وتم تسجيل الاستلام.</p>}
        <p>اكتمل الحفل. يمكنك استعادة الصورة من رابط دعوتك دون تكرار الحفل.</p>
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <footer className="flex justify-center gap-5 text-sm">
      {phase!=='entry'&&phase!=='joining'&&<button onClick={audio}>{sound?'كتم الصوت':'تشغيل الموسيقى'}</button>}
      <BackToCampus/>
    </footer>
  </section>
}
