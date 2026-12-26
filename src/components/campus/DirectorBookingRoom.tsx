'use client'

import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react'
import {DirectorRoomPreview} from './DirectorRoomPreview'
import {DirectorCaseStatus} from './DirectorCaseStatus'
import {DirectorInterviewChat} from './DirectorInterviewChat'
import {DirectorDisplaySelector} from './DirectorDisplaySelector'
import {directorCaseKindLabel} from '@/lib/campus-director-case-label'

function returnToScene(event: React.MouseEvent<HTMLAnchorElement>){
  if(window.parent===window)return
  event.preventDefault()
  window.parent.postMessage('campus:close-director',window.location.origin)
}

type Case={caseId:string;type:string;decidedAt:string;semester?:number;caseTitle?:string;programTitle?:string}
type Slot={startsAt:string;endsAt:string}
type Booking=Slot&{id:string;state:'BOOKED'|'IN_SESSION';stage:'waiting'|'ready'|'closed';caseChanged?:boolean}
type Snapshot={cases:Case[];slots:Slot[];booking:Booking|null}
const date=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})
const showDate=(value:string)=>date.format(new Date(value))
const keyOf=(item:Case)=>JSON.stringify([item.type,item.caseId,item.decidedAt])
const label=(item:Case)=>[
  item.type==='REOPEN_REJECTED'&&item.semester?'رفض طلب إعادة فتح الفصل '+item.semester:directorCaseKindLabel(item.type),
  item.programTitle,item.caseTitle,
].filter(Boolean).join(' · ')
const message:Record<string,string>={
  DIRECTOR_SLOT_TAKEN:'أخذ شخص آخر الموعد. حدّث القائمة واختر وقتًا آخر.',
  DIRECTOR_SLOT_CHANGED_RETRY:'تغيّر الموعد أثناء الحجز. حدّث القائمة وحاول مجددًا.',
  DIRECTOR_CASE_OR_SLOT_CHANGED:'تغيّرت القضية أو الموعد. حدّث القائمة واخترهما من جديد.',
  DIRECTOR_ALREADY_BOOKED:'لديك حجز مختلف. لم نحفظ التغييرات الجديدة.',
  DIRECTOR_CASE_CHANGED:'تغيّرت القضية المسجّلة ولا يمكن فتح هذه المقابلة.',
  DIRECTOR_WAITING:'لسه ما حان موعدك. يمكنك الانتظار هنا.',
  DIRECTOR_BOOKING_CLOSED:'الموعد مغلق. يمكنك مراجعة القائمة.',
  DIRECTOR_CHECK_UNAVAILABLE:'تعذّر التحقق الآن. حاول مجددًا.',
}
const primary='min-h-11 rounded-xl bg-[#174b43] px-4 py-2 font-bold text-white disabled:opacity-50'
const secondary='min-h-11 rounded-xl border border-slate-300 px-4 py-2 font-semibold disabled:opacity-50'
const field='block w-full rounded-xl border border-slate-300 bg-white p-3 text-slate-950'

export function DirectorBookingRoom({recommendationsEnabled=false,viewerId}:{recommendationsEnabled?:boolean;viewerId:string}){
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null)
  const [problem,setProblem]=useState('')
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [caseKey,chooseCase]=useState('')
  const [dateKey,chooseDate]=useState('')
  const [summary,setSummary]=useState('')
  const [time,setTime]=useState(Date.now)
  const [displayCleanup,setDisplayCleanup]=useState(0)
  const active=useRef<AbortController|null>(null)

  const load=useCallback(async(signal:AbortSignal)=>{
    try {
      const r=await fetch('/api/campus/director/bookings',{cache:'no-store',credentials:'same-origin',signal})
      if(!r.ok)throw Error()
      const next=await r.json() as Snapshot
      if(!Array.isArray(next.cases)||!Array.isArray(next.slots))throw Error()
      if(!signal.aborted){setSnapshot(next);setProblem('')}
      return true
    }catch{
      if(!signal.aborted)setProblem('تعذّر قراءة القضايا والمواعيد. أعد المحاولة.')
      return false
    }
  },[])
  const refresh=useCallback(()=>{
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    setBusy(true)
    void load(controller.signal).finally(()=>{
      if(active.current===controller){active.current=null;setBusy(false)}
    })
  },[load])

  useEffect(()=>{
    const id=window.setTimeout(refresh,0)
    const timer=window.setInterval(()=>setTime(Date.now()),1000)
    window.addEventListener('online',refresh)
    return ()=>{
      window.clearTimeout(id);window.clearInterval(timer)
      window.removeEventListener('online',refresh)
      active.current?.abort();active.current=null
    }
  },[refresh])

  const act=async(body:Record<string,string>)=>{
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    setBusy(true);setNotice('');setProblem('')
    try {
      const r=await fetch('/api/campus/director/bookings',{
        method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',
        body:JSON.stringify(body),signal:controller.signal,
      })
      const result=await r.json() as {code?:string}
      if(controller.signal.aborted)return
      const outcome=result.code??''
      if(r.ok&&body.action==='book')setSummary('')
      if(r.ok||[404,409].includes(r.status))await load(controller.signal)
      if(controller.signal.aborted)return
      const phrase=message[outcome]??(r.ok?
        (body.action==='book'?'تم حجز الموعد. احتفظ بوقته.':body.action==='enter'?'تم التحقق من حقك في دخول المكتب.':'تم إنهاء الموعد.'):
        'تعذّر إكمال الطلب. حاول مرة ثانية.')
      if(!r.ok)setProblem(phrase)
      else setNotice(phrase)
    }catch{
      if(controller.signal.aborted)return
      // Re-read, never replay a write or attribute a concurrent change to this tab.
      if(body.action==='book'||body.action==='cancel'){
        const refreshed=await load(controller.signal)
        if(refreshed&&!controller.signal.aborted)setProblem('انقطع الاتصال. هذه حالة الحجز الحالية، ولم نتمكن من تأكيد نتيجة طلبك.')
      }else setProblem('انقطع الاتصال. حدّث الصفحة للتحقق قبل إعادة الطلب.')
    }
    finally{if(active.current===controller){active.current=null;setBusy(false)}}
  }

  const selected=snapshot?.cases.find(item=>keyOf(item)===caseKey)
  const slot=snapshot?.slots.find(item=>item.startsAt===dateKey)
  const booking=snapshot?.booking
  const seconds=booking?Math.max(0,Math.ceil((Date.parse(booking.startsAt)-time)/1000)):0
  const clockEnded=booking?time>=Date.parse(booking.endsAt):false
  const inside=booking?.state==='IN_SESSION'&&booking.stage==='ready'&&!clockEnded
  const cancelBooking=()=>{
    if(booking&&window.confirm('تأكيد إلغاء موعد '+showDate(booking.startsAt)+' بتوقيت غزة؟')){
      void act({action:'cancel',bookingId:booking.id})
    }
  }
  const submit=(event:FormEvent)=>{
    event.preventDefault()
    if(!selected||!slot)return
    if(!window.confirm('تأكيد حجز موعد '+showDate(slot.startsAt)+' بتوقيت غزة؟\n'+label(selected)+'\n'+summary.trim()))return
    void act({action:'book',caseId:selected.caseId,caseType:selected.type,decidedAt:selected.decidedAt,startsAt:slot.startsAt,summary})
  }

  return <main dir="rtl" className="min-h-screen bg-[#f6f3eb] px-4 py-8 text-[#102824]">
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="rounded-3xl bg-[#102824] p-5 text-white sm:p-8">
        <a href="/campus" onClick={returnToScene} className="text-sm font-semibold underline">العودة إلى المقر</a>
        <p className="mt-5 text-sm text-[#b9ded4]">مكتب مراجعة الحالات المستعصية · معاينة</p>
        <h1 className="text-2xl font-black sm:text-4xl">مكتب الدكتور محمد</h1>
        <p className="mt-3 max-w-xl">للقرارات السابقة الموثقة فقط. حجز المقابلة لا يغيّر القرار الرسمي.</p>
      </header>
      {recommendationsEnabled&&<DirectorCaseStatus viewerId={viewerId}/>}
      {problem&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-red-900">{problem}</p>}
      {notice&&<p role="status" className="rounded-xl bg-teal-50 p-3">{notice}</p>}
      <button type="button" disabled={busy} className={secondary} onClick={refresh}>{busy?'جارٍ التحقق…':'تحديث المواعيد'}</button>
      {booking?<section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-black">{inside?'وصلت إلى المكتب':booking.caseChanged?'تغيّرت القضية':clockEnded?'انتهى وقت الموعد':'غرفة الانتظار الخاصة'}</h2>
        <p>موعدك: {showDate(booking.startsAt)} بتوقيت غزة. النهاية: {showDate(booking.endsAt)}.</p>
        {inside?<><DirectorRoomPreview showDisplayOptions={false}/>
          <p className="rounded-xl bg-teal-50 p-3 text-sm font-semibold text-teal-950">
            تمييز واضح: <strong>المقابلة الكتابية أدناه مع المراجع البشري المعيّن</strong>، بينما خيارات <strong>العرض الرقمي/Anam</strong> مسار مستقل تجريبي ولا ترسل بيانات قضيتك لأي مزوّد خارجي.
          </p>
          {recommendationsEnabled&&<DirectorInterviewChat key={booking.id} bookingId={booking.id}/>}
          <DirectorDisplaySelector bookingId={booking.id} cleanupToken={displayCleanup}/>
          <button type="button" className={secondary} disabled={busy} onClick={()=>{setDisplayCleanup(n=>n+1);void act({action:'end',bookingId:booking.id})}}>إنهاء الزيارة</button>
        </>:booking.caseChanged?<>
          <p>قرار القضية لم يعد مطابقًا للحجز. راجع القرار المحدّث.</p>
          <button type="button" className={secondary} disabled={busy} onClick={booking.state==='IN_SESSION'?()=>void act({action:'end',bookingId:booking.id}):cancelBooking}>إغلاق الحجز</button>
        </>:clockEnded?<p>اضغط تحديث للتحقق من توفر موعد آخر.</p>:<>
          <p>{seconds>0?'باقي '+Math.ceil(seconds/60)+' دقيقة حتى موعدك.':'حان موعدك. اضغط الدخول حتى نتحقق من قضيتك من جديد.'}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy||seconds>0} className={primary} onClick={()=>void act({action:'enter',bookingId:booking.id})}>ادخل إلى المكتب</button>
            <button type="button" disabled={busy} className={secondary} onClick={cancelBooking}>إلغاء الموعد</button>
          </div>
        </>}
      </section>:snapshot?.cases.length? <form onSubmit={submit} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-black">احجز موعد المقابلة</h2>
        <label className="block space-y-1"><span>القضية الموثّقة</span>
          <select required className={field} value={caseKey} onChange={e=>chooseCase(e.target.value)}>
            <option value="">اختر القضية</option>{snapshot.cases.map(item=><option key={keyOf(item)} value={keyOf(item)}>{label(item)} · {showDate(item.decidedAt)}</option>)}
          </select>
        </label>
        {snapshot.slots.length?<label className="block space-y-1"><span>الموعد بتوقيت غزة</span>
          <select required className={field} value={dateKey} onChange={e=>chooseDate(e.target.value)}>
            <option value="">اختر الموعد</option>{snapshot.slots.map(item=><option key={item.startsAt} value={item.startsAt}>{showDate(item.startsAt)}</option>)}
          </select>
        </label>:<p>لا مواعيد معروضة الآن. يمكنك تحديث القائمة لاحقًا.</p>}
        <label className="block space-y-1"><span>شو حابب تراجع في القرار؟</span>
          <textarea required minLength={3} maxLength={600} className={field} rows={4} value={summary} onChange={e=>setSummary(e.target.value)} placeholder="اكتب ملخصًا قصيرًا، بلا كلمات مرور أو بيانات دفع"/>
        </label>
        <button type="submit" className={primary} disabled={busy||!selected||!slot||summary.trim().length<3}>احجز الموعد</button>
      </form>:snapshot&&<section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-black">ما في قضية مؤهلة للمقابلة الآن</h2>
        <p>ابدأ بمراجعة المكتب المختص. يظهر الحجز هون إذا كان عندك رفض سابق موثّق يشمله مكتب الدكتور محمد.</p>
        <a className="font-semibold underline" href="/campus" onClick={returnToScene}>ارجع للاستقبال</a>
      </section>}
    </div>
  </main>
}
