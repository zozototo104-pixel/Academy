"use client";
import { CampusSchedule } from "./CampusSchedule";
import { studentSchedule } from "../../lib/campus-schedule";
import {CeremonyCertificate,Invitations} from "./Graduation";
import {Review,type HubState} from "./CampusHub";
import {StudyTasks} from "./StudyTasks";
import {SharedSpace} from "./CampusPresence";
import {CampusBoard,useMeetings} from "./CampusBoard";
import {useEffect,useRef,useState} from "react";
import {studyFacts} from "./campus-academic";
import {directory,halls} from "./campus-data";
import type {VisitData} from "./CampusDesk";
import type {Shelf} from "./CampusLibrary";
import {InRoomAction,canOpenService,type Service} from "./CampusService";
import {bookingLabel,type Snapshot} from "../../lib/campus-office";
import {restrictedCampusAccount} from "../../lib/campus-door";

type Actions={enterLecture?:(id:string)=>void;data?:VisitData|null;openService:(s:Service)=>void;choose:(id:string,programId?:string)=>void;interest:(id:string)=>void};
const btn="rounded-xl bg-teal-800 px-3 py-2 text-sm text-white disabled:opacity-50";
const input="min-w-0 rounded-lg bg-white p-2 text-slate-900";
const normalize=(s:string)=>s.replace(/[أإآ]/g,"ا").replace(/[ً-ْـ]/g,"").replace(/ة/g,"ه").toLowerCase();

function modeName(mode?:string){
  return mode==="AI_SELF_STUDY"?"دراسة ذاتية بالذكاء الاصطناعي":mode==="HUMAN_LECTURER"?"دراسة بمحاضر بشري":"راجع نمط الدراسة في برنامجك";
}
function NextStudy({id}:{id:string}){
  const [lines,show]=useState<string[]>();
  useEffect(()=>{
    const request=new AbortController();
    const timer=setTimeout(()=>request.abort(),12000);
    let active=true;
    fetch("/api/progress?programId="+encodeURIComponent(id),{signal:request.signal,cache:"no-store"}).then(async r=>{
      if(!r.ok)throw Error();
      const record=await r.json();
      if(active)show([...new Set([...studyFacts(id,record,"التقدم"),...studyFacts(id,record,"واجب")])]);
    }).catch(()=>{if(active)show(["تعذّرت قراءة الخطة. افتح البرنامج للتحقق."]);}).finally(()=>clearTimeout(timer));
    return ()=>{active=false;clearTimeout(timer);request.abort();};
  },[id]);
  return <details><summary className="text-amber-200">خطتك الدراسية والواجبات · {lines?.[0]||"تحميل…"}</summary>{lines?.slice(1).map(line=><p key={line}>{line}</p>)}</details>;
}

export function Reception({data,enterLecture,choose,interest,openService}:Actions){
  const [field,type]=useState("");
  const [degree,setDegree]=useState("");
  const words=normalize(field+" "+degree).split(/\s+/).filter(w=>w.length>1);
  const cards=data?.cards||[];
  const lectureProgram=data?.programs.length===1 ? data.programs[0] : undefined;
  const {sessions}=useMeetings(lectureProgram?.id??"","",Boolean(enterLecture &&
    data?.role==="STUDENT" && lectureProgram?.lectures && cards.some(c=>c.sessionId)));
  const offers=cards.filter(c=>c.label==="فتح طلب الالتحاق").map(c=>({c,score:words.filter(w=>normalize(c.title+" "+c.detail).includes(w)).length})).filter(r=>!words.length||r.score).sort((a,b)=>b.score-a.score);
  const records=cards.filter(c=>!["مراجعة المنحة","منحة ممتلئة","فتح طلب الالتحاق"].includes(c.label));
  const groups=data?.role==="STUDENT" && lectureProgram?.state==="active" ? new Map<string,typeof records>() : null;
  if(groups) for(const card of records){
    if(card.sessionId && card.startsAt && lectureProgram?.lectures && card.programId===lectureProgram.id)continue;
    groups.set(card.desk,[...(groups.get(card.desk)??[]),card]);
  }
  const renderCard=(c:typeof cards[number],i:number)=>(
      <div key={i} className="rounded-lg bg-black/20 p-2"><strong>{c.title}</strong><p>{c.detail}</p>
      {enterLecture&&c.sessionId&&sessions?.some(s=>s.open&&s.id===c.sessionId&&s.programId===c.programId)&&<button className={btn+" m-1"} onClick={()=>enterLecture(c.sessionId!)}>ادخل قاعة هذا اللقاء</button>}
      {canOpenService(c.href)?<button className={btn} onClick={()=>openService(c)}>{c.label}</button>:<button className={btn} onClick={()=>choose(c.desk)}>{c.label}</button>}</div>);
  const restriction=restrictedCampusAccount(data);
  if(restriction) return <section aria-label="حالة حسابك" className="space-y-2 rounded-xl bg-teal-900/50 p-3 text-white">
    <p>{restriction.message}</p>
    <button type="button" className={btn}
      onClick={()=>openService({href:restriction.href,label:restriction.label})}>{restriction.label}</button>
  </section>;
  if(data?.staffSummary) return <section className="rounded-xl bg-teal-900/50 p-3 text-white">
    <p>{data.staffSummary}</p>
    <button className={btn} onClick={()=>openService(data.admin
      ? {href:"/admin?tab=campus",label:"إدارة المقر"}
      : {href:"/supervisor?section=students",label:"متابعة طلابي"})}>{data.admin?"إدارة المقر":"متابعة طلابي"}</button>
  </section>;
  return <section className="space-y-2 rounded-xl bg-teal-900/50 p-3 text-sm leading-6 text-white">
    <b>{data?.name?"أهلًا "+data.name+" · متابعة حسابك":"أهلًا بك · نختار التخصص معًا"}</b>
    {data?.programs.filter(p=>p.study).slice(0,3).map(p=><div key={p.id}><b>{p.title} · {modeName(p.studyMode)}</b><NextStudy id={p.id}/></div>)}
    {data && <CampusSchedule rows={studentSchedule(data,lectureProgram)}
      join={enterLecture && (id=>sessions?.some(s=>s.open && s.id===id && s.programId===lectureProgram?.id) ? ()=>enterLecture(id) : undefined)}/>}
    {groups ? Array.from(groups, ([desk, items])=>
      <details key={desk} className="rounded-lg bg-black/20 px-2">
        <summary className="min-h-11 cursor-pointer py-3 font-bold text-amber-100">
          {directory.find(person=>person.id===desk)?.role ?? items[0].label} ({items.length})
          <span className="block truncate text-xs font-normal text-white">{items[0].title}</span>
        </summary>
        {items.map(renderCard)}
      </details>) : records.map(renderCard)}
    {!data?.programs.length && <><div className="grid gap-2 sm:grid-cols-2"><input className={input} placeholder="مؤهلي أو الدرجة المطلوبة" value={degree} onChange={e=>setDegree(e.target.value)}/><input className={input} placeholder="مجال العمل أو التخصص" value={field} onChange={e=>type(e.target.value)}/></div>
    <p>مطابقة كلمات مع بيانات البرامج المتاحة. القبول يعتمد على مراجعة الوثائق. عند الدخول الجديد تفقّد بريدك لرمز التأكيد.</p>
    {offers.slice(0,3).map(({c})=><details key={c.href}><summary className="cursor-pointer text-amber-200">{c.title}</summary><p>{c.detail}</p>
      <button className={btn} onClick={()=>{interest(c.programId||"");choose("finance-scholarships");}}>اسأل عن منح البرنامج</button>{" "}
      <button className={btn} onClick={()=>{interest(c.programId||"");openService(c);}}>فتح طلب الالتحاق</button></details>)}
    {!offers.length&&<button className={btn} onClick={()=>choose("admissions-officer")}>ما في تطابق حاليًا · استفسر من القبول</button>}</>}
  </section>;
}

function Board(){
  const canvas=useRef<HTMLCanvasElement>(null);
  return <div><canvas width={800} height={230} ref={canvas} aria-label="سبورة رسم شخصية" className="w-full touch-none rounded-xl bg-[#103e36]"
    onPointerDown={e=>{const c=e.currentTarget;c.setPointerCapture(e.pointerId);const ctx=c.getContext("2d");ctx?.beginPath();ctx?.moveTo(e.nativeEvent.offsetX*800/c.clientWidth,e.nativeEvent.offsetY*230/c.clientHeight);}}
    onPointerMove={e=>{const c=e.currentTarget;const ctx=c.getContext("2d");if(!ctx||!c.hasPointerCapture(e.pointerId))return;
      ctx.strokeStyle="#fffad3";ctx.lineWidth=3;ctx.lineTo(e.nativeEvent.offsetX*800/c.clientWidth,e.nativeEvent.offsetY*230/c.clientHeight);ctx.stroke();}}/>
    <button onClick={()=>canvas.current?.getContext("2d")?.clearRect(0,0,800,230)}>مسح السبورة الشخصية</button></div>;
}

export function Slides({text}:{text:string}){
  const slides=text.split(/\n+|(?<=\.)\s+/).filter(t=>t.trim().length>6);
  const [index,go]=useState(0);
  const [answers,mark]=useState<Record<number,string>>({});
  const slide=slides[index]||text;
  const choices=[...new Set((text.match(/[\u0621-\u064a]{5,}/g)||[]))];
  const answer=choices.find(w=>slide.includes(w));
  const options=answer?[answer,...choices.filter(c=>c!==answer).slice(index%3,index%3+2)].sort():[];
  useEffect(()=>()=>window.speechSynthesis?.cancel(),[]);
  return <section className="space-y-3">
    <div className="rounded-2xl border-4 border-amber-800 bg-[#103e36] p-5 text-xl leading-10 text-white">{slide}</div>
    <div className="flex flex-wrap items-center gap-2"><button className={btn} disabled={!index} onClick={()=>go(index-1)}>السابق</button>
    {index+1} / {slides.length||1}<button className={btn} disabled={index+1>=slides.length} onClick={()=>go(index+1)}>التالي</button>
    <button className={btn} onClick={()=>{
      const voice=window.speechSynthesis?.getVoices().find(v=>v.localService&&v.lang.startsWith("ar"));
      if(!voice)return window.alert("لا يتوفر صوت عربي محلي على جهازك.");
      window.speechSynthesis.cancel();const line=new SpeechSynthesisUtterance(slide);line.voice=voice;line.lang=voice.lang;window.speechSynthesis.speak(line);
    }}>قراءة الشريحة</button><button onClick={()=>window.speechSynthesis?.cancel()}>إيقاف</button></div>
    {answer&&options.length>1&&<details><summary>تدريب ذاتي · أكمل العبارة دون تسجيل درجات</summary><p>{slide.replace(answer,"_____")}</p>
    {options.map(w=><button key={w} className={btn+" m-1"} onClick={()=>mark({...answers,[index]:w})}>{w}</button>)}
    <p aria-live="polite">{answers[index]&&(answers[index]===answer?"صحيح":"راجع الشريحة وحاول مرة أخرى")}</p></details>}
    <Board/>
  </section>;
}

function MeetingOffice({office,programId}:{office?:Snapshot;programId?:string}){
  if(!office)return <p role="status">جارٍ التحقق من مكتب الإشراف…</p>;
  const matches=office.cards.filter(c=>c.scope==="advisor" && (programId
    ? !c.incoming && c.program===programId : c.incoming && office.staff));
  if(programId && matches.length!==1)return <p role="status">لم نجد مكتبًا واحدًا متاحًا لهذا البرنامج. راجع تعيين المشرف في المراسلات.</p>;
  if(!matches.length)return <p>لا توجد طلبات لقاء من طلابك حاليًا.</p>;
  return <section className="space-y-2" aria-label="مواعيد الإشراف">
    {matches.map(c=><div key={c.id} className="space-y-1 rounded-xl border border-teal-200 bg-white p-3">
      <strong>{c.name} · {c.title}</strong>
      {c.appointment&&<p>{bookingLabel(c.booking)} · {new Date(c.appointment).toLocaleString("ar",{dateStyle:"medium",timeStyle:"short"})} بتوقيت جهازك</p>}
      <button type="button" className={btn+" min-h-11"} onClick={()=>window.dispatchEvent(new CustomEvent("campus-office",{detail:{line:c.id}}))}>
        {c.incoming?"مراجعة الطلب وفتح المكتب":c.appointment&&c.booking!=="expired"?"متابعة الموعد وفتح المكتب":"تحديد موعد مع المشرف"}
      </button>
    </div>)}
  </section>;
}

type SupervisionPreview={
  supervisorName:string;
  lastRequest?:{id:string;content:string;createdAt:string};
};

function Appointment({programId,title}:{programId:string;title:string}){
  const [status,notify]=useState("");
  const [pending,lock]=useState(false);
  const [sent,finish]=useState(false);
  const [preview,setPreview]=useState<SupervisionPreview|null>();
  const [loadingState,setLoadingState]=useState(false);
  const inFlight=useRef(false);
  const attempt=useRef<{payload:string;key:string}|null>(null);

  async function refreshState(){
    if(loadingState)return;
    setLoadingState(true);
    try{
      const res=await fetch("/api/my/supervision",{cache:"no-store"});
      if(!res.ok){setPreview(null);return;}
      const {meetingSelection}=await import("../../lib/campus-meeting");
      const {supervision}=await res.json() as {supervision:{admission:{programId:string;id:string;status:string;supervisionMode:string;supervisor?:{id:string;name:string}};messages?:{id:string;senderRole:string;content:string;createdAt:string}[]}[]};
      const selected=meetingSelection(supervision,{pathname:"/dashboard/program/"+encodeURIComponent(programId),search:"?tab=supervision&campusMeeting=1"});
      const row=selected?.[0];
      if(!row?.admission?.supervisor){setPreview(null);return;}
      const lastRequest=[...(row.messages??[])].reverse().find(m=>m.senderRole==="STUDENT"&&m.content.startsWith("طلب لقاء إشرافي · "));
      setPreview({supervisorName:row.admission.supervisor.name,lastRequest});
    }catch{setPreview(null);}
    finally{setLoadingState(false);}
  }

  async function submit(content:string){
    const trimmed=content.trim();
    if(!trimmed||inFlight.current||sent)return;
    inFlight.current=true;
    lock(true);notify("");
    let postedAdmissionId="";
    let postedSupervisorId="";
    let postedRequestKey="";
    const fullContent="طلب لقاء إشرافي · "+trimmed;
    try{
      const res=await fetch("/api/my/supervision",{cache:"no-store"});
      if(!res.ok)throw Error();
      const {meetingSelection,meetingRequestAttempt}=await import("../../lib/campus-meeting");
      const {supervision}=await res.json() as {supervision:{admission:{programId:string;id:string;status:string;supervisionMode:string;supervisor?:{id:string;name:string}};messages?:{id:string;senderRole:string;content:string;createdAt:string}[]}[]};
      const selected=meetingSelection(supervision,{pathname:"/dashboard/program/"+encodeURIComponent(programId),search:"?tab=supervision&campusMeeting=1"});
      const row=selected?.[0];
      const target=row?.admission;
      if(!row||!target?.supervisor){attempt.current=null;notify("لم أتحقق من مشرف بشري وحيد لهذا البرنامج. راجع الإشراف.");return;}
      if(!window.confirm("إرسال طلب لقاء إلى "+target.supervisor.name+" بخصوص "+title+"؟"))return;
      attempt.current=meetingRequestAttempt(attempt.current,{admissionId:target.id,supervisorId:target.supervisor.id,content:fullContent,mode:"TEXT"});
      postedAdmissionId=target.id;
      postedSupervisorId=target.supervisor.id;
      postedRequestKey=attempt.current.key;
      const answer=await fetch("/api/supervisor/messages",{method:"POST",cache:"no-store",headers:{"content-type":"application/json"},body:JSON.stringify({admissionId:target.id,meetingSupervisorId:target.supervisor.id,requestKey:attempt.current.key,content:fullContent,mode:"TEXT",audience:"HUMAN"})});
      if(answer.status===409){attempt.current=null;notify("لم يُرسل الطلب: تغيّر المشرف أو لم يعد متاحًا. أعد مراجعة المستلم قبل الإرسال.");return;}
      const body=await answer.json();
      if(!answer.ok || body?.ok!==true)throw Error();
      attempt.current=null;
      finish(true);
      if(body.message?.id){
        setPreview({supervisorName:target.supervisor.name,lastRequest:{id:body.message.id,content:body.message.content??fullContent,createdAt:body.message.createdAt??new Date().toISOString()}});
      }
      notify(body.duplicate?"تم تأكيد حفظ طلبك في السجل الرسمي دون تكرار. تابع رد المشرف في الإشراف لتأكيد الموعد.":"أُرسل الطلب وحُفظ في السجل الرسمي. تابع رد المشرف في الإشراف لتأكيد الموعد.");
    }catch{
      if(postedAdmissionId&&postedSupervisorId&&postedRequestKey){
        try{
          const check=await fetch("/api/supervisor/messages?admissionId="+encodeURIComponent(postedAdmissionId)+"&scope=SUPERVISION&requestKey="+encodeURIComponent(postedRequestKey)+"&meetingSupervisorId="+encodeURIComponent(postedSupervisorId),{cache:"no-store"});
          if(check.ok){
            const page=await check.json() as {verifiedMessageId?:string;matchedMessage?:{id:string;content:string;createdAt:string}|null};
            const saved=page.matchedMessage&&page.verifiedMessageId&&page.matchedMessage.id===page.verifiedMessageId?page.matchedMessage:null;
            if(saved){
              attempt.current=null;
              finish(true);
              setPreview(prev=>prev?{...prev,lastRequest:saved}:prev);
              notify("وصل طلبك وحُفظ في السجل الرسمي بعد التحقق من المعرّف الرسمي؛ لم يُكرَّر الإرسال.");
              return;
            }
          }
        }catch{/* keep honest verification error below */}
      }
      notify("تعذّر تأكيد الحفظ في السجل الرسمي؛ بقيت مسودتك محفوظة ويمكنك إعادة المحاولة بأمان بنفس الطلب.");
    }
    finally{inFlight.current=false;lock(false);}
  }
  return <details onToggle={e=>{if((e.currentTarget as HTMLDetailsElement).open&&preview===undefined)void refreshState();}}>
    <summary>طلب لقاء مع المشرف بالمراسلة · {title}</summary>
    <div className="my-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
      {loadingState&&<p role="status">جارٍ التحقق من حالة الإشراف الحالية…</p>}
      {preview&&<p>المستلم الرسمي: <b>{preview.supervisorName}</b></p>}
      {preview?.lastRequest&&<p>آخر طلب محفوظ · {new Date(preview.lastRequest.createdAt).toLocaleString("ar",{timeZone:"Asia/Gaza",dateStyle:"short",timeStyle:"short"})} · {preview.lastRequest.content}</p>}
      {preview===null&&!loadingState&&<p>تعذّر عرض حالة الإشراف المسبقة. سيُعاد التحقق الرسمي قبل الإرسال.</p>}
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void submit(String(new FormData(e.currentTarget).get("content")));}}>
        <textarea required name="content" className={input+" w-full border"} maxLength={850} disabled={pending||sent} placeholder="رسالة للمشرف بخصوص اللقاء. لتثبيت وقت استخدم تحديد موعد."/>
        <button disabled={pending||sent} className={btn}>مراجعة المستلم وإرسال الطلب</button><p role="status">{status}</p>
      </form>
    </div>
  </details>;
}

const destinations:Record<string,[string,string,string,string]>={
 meetings:["academic-supervisor","اسأل المشرف الأكاديمي","/dashboard?tab=messages","المراسلات"],
 graduation:["administration","إجراءات التخرج","/verify","تحقق من شهادة"],
 alumni:["advisor","الإرشاد بعد التخرج","/directory","دليل الأكاديمية"],
 international:["administration","الاعتماد والشراكات","/agent","الوكالات"],
 lounge:["reception","لقاء الاستقبال","/contact","تواصل مع الأكاديمية"]
};
const requests:Record<string,string>={
  lounge:"اقتراح نشاط طلابي للإدارة أو طلب المشاركة في النشاط المعلن",
  international:"طلب شراكة أو استفسار عن الاعتراف بالمؤهل في دولة محددة",
  alumni:"طلب متابعة خريج أو ترشيح فرصة مهنية",
  graduation:"طلب المشاركة في حفل التخرّج أو الاستفسار عن إصدار الشهادة",
  career:"طلب جلسة إرشاد مهني حسب المؤهل والهدف",
  "research-centre":"طلب مراجعة مقترح بحث أو موعد مناقشة",
  practice:"طلب تدريب على موضوع أو وحدة",
  meetings:"طلب موعد مع الإدارة",
  "lecture-hall":"استفسار عن لقاء أو مشكلة في دخول المحاضرة"
};
export function Hall(props:Actions&{today?:React.ReactNode;office?:Snapshot;initialSession?:string;tickets?:HubState["tickets"];news?:string;id:string;close:()=>void;library:(s:Shelf)=>void;onActivitySaved?:()=>void}){
  const {id,close,library,choose,data,openService,onActivitySaved}=props;
  const modal=useRef<HTMLDialogElement>(null);
  const [program,pick]=useState("");
  const [activeSession,setActiveSession]=useState(props.initialSession??"");
  const programs=data?.programs.filter(p=>!p.applicantOnly)||[];
  const selected=programs.find(p=>p.id===program)??(programs.length===1?programs[0]:undefined);
  const {sessions}=useMeetings(
    selected?.id??"",
    activeSession,
    id==="lecture-hall" && Boolean(data?.role==="STUDENT" && selected?.state==="active" && selected.lectures),
  );
  const advisorMatches=selected?.humanSupervisor && props.office
    ? props.office.cards.filter(c=>!c.incoming && c.scope==="advisor" && c.program===selected.id)
    : [];
  const advisorLine=advisorMatches.length===1 ? advisorMatches[0].id : undefined;
  const openAdvisorOffice=advisorLine
    ? ()=>window.dispatchEvent(new CustomEvent("campus-office",{detail:{line:advisorLine}}))
    : undefined;
  const joinFromSchedule=id==="lecture-hall"
    ? (sessionId:string)=>sessions?.some(s=>s.open && s.id===sessionId && (!selected || s.programId===selected.id))
      ? ()=>setActiveSession(sessionId)
      : undefined
    : undefined;
  const target=destinations[id];
  useEffect(()=>{const d=modal.current;d?.showModal();return ()=>d?.close();},[]);
  const labels:Record<string,string>={graduation:"فتح الشهادات",alumni:"فتح الشهادات",meetings:"فتح الإشراف","research-centre":"بحث التخرج","lecture-hall":"فتح المحاضرات",practice:"فتح التقييمات"};
  return <dialog data-campus-window="room" dir="rtl" ref={modal} onCancel={close} className="m-auto max-h-[90dvh] w-[min(92vw,740px)] space-y-4 overflow-auto rounded-2xl bg-slate-50 p-5 text-slate-900 backdrop:bg-black/75">
    <header className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-slate-50 py-1"><h2 className="text-xl font-bold">{halls.find(h=>h.id===id)?.role}</h2><button onClick={close}>عودة للمقر ×</button></header>
    {props.today}
    {(id==="graduation"||id==="alumni") && selected?.state==="GRADUATED" && data?.cards.map(c=>
      c.completionId && c.programId===selected.id && <section key={c.completionId}
        className="space-y-3 rounded-xl border-4 border-double border-amber-500 bg-[#132443] p-5 text-center text-white">
        <h3 className="font-bold text-amber-200">{c.title}</h3>
        <p>{c.detail}</p>
        <CeremonyCertificate id={c.completionId}/>
      </section>)}
    {(id==="graduation"||id==="alumni")&&(data?.admin?<button className={btn} onClick={()=>openService({href:"/admin?tab=campus&section=graduation",label:"دعوات الخريجين"})}>دعوات الخريجين</button>:<Invitations programId={selected?.id}/>)}
    {data && (id==="lecture-hall" || id==="meetings") &&
      <CampusSchedule rows={studentSchedule(data,selected)} join={joinFromSchedule} office={openAdvisorOffice}/>}
    {id==="lecture-hall"?<>
      {programs.length>1&&<select className={input+" w-full border"} value={program} onChange={e=>{pick(e.target.value);setActiveSession("");}} aria-label="برنامج المحاضرات">
        <option value="">اختر برنامج المحاضرات</option>{programs.map(p=><option value={p.id} key={p.id}>{p.title} · {modeName(p.studyMode)}</option>)}
      </select>}
      {selected&&<p>{selected.title} · {modeName(selected.studyMode)}</p>}
      {selected?.studyMode==="AI_SELF_STUDY"&&<div className="space-y-2 rounded-xl bg-sky-950 p-3 text-white">
        <NextStudy id={selected.id}/>
        <button className={btn} onClick={()=>choose("lecturer",selected?.id)}>اشرح لي وحدتي مع المحاضر الذكي</button>{" "}
        <button className={btn} onClick={()=>library("unit")}>شروح الوحدات</button>{" "}
        <button className={btn} onClick={()=>openService({href:"/dashboard/program/"+encodeURIComponent(selected.id)+"?section=units",label:"استكمال الدراسة"})}>استكمال الدراسة والاختبارات</button>
        <p>دراستك ذاتية. تظهر دعواتك الشخصية ومواعيد الإشراف بشكل مستقل عن محاضرات الدفعة.</p>
      </div>}
      {data?.role==="STUDENT" && selected?.state==="active" && selected.lectures && selected.studyMode!=="AI_SELF_STUDY" &&
        <nav aria-label="خدمات قاعة المحاضرات" className="flex flex-wrap gap-2">
          {([["meetings","لقاءاتي مع المشرف"],["recordings","المحاضرات المنشورة"],["papers","المحاضرات الورقية وملفات PDF"]] as const).map(([view,label])=>
            <button key={view} type="button" className={btn} onClick={()=>openService({
              href:"/campus/lectures/"+encodeURIComponent(selected.id)+"?view="+view,
              label:label+" · "+selected.title,
            })}>{label}</button>)}
        </nav>}
      {(data?.admin||data?.role==="SUPERVISOR"||selected?.lectures)&&
        <CampusBoard key={selected?.id ?? program} programId={selected?.id ?? program} initial={program?"":props.initialSession} selectedSession={activeSession} onSessionChange={setActiveSession}/>}
    </>:<SharedSpace key={"space-"+id} place={id} programs={programs}/>}
    {data&&!data.admin&&<Review key={"review-"+id} desk={id} tickets={props.tickets} service={requests[id]}/>}
    {props.news&&<p className="whitespace-pre-line rounded-xl bg-amber-100 p-3">{props.news}</p>}
    {id==="practice" && selected?.study && selected.state==="active" && data?.role==="STUDENT" &&
      <StudyTasks key={selected.id} programId={selected.id} training onActivitySaved={onActivitySaved}/>}
    {id==="research-centre" && <section className="space-y-3 rounded-xl bg-white p-3">
      {data?.role==="STUDENT" && <>
        <InRoomAction className={btn} href="/dashboard?tab=researcher" label="بوابة الباحث · النشر والتحكيم"/>
        {selected && <>
          <h3 className="font-bold">{selected.title}</h3>
          {data.cards.filter(c=>c.label==="بحث التخرج" && c.programId===selected.id).map(c=><p key={c.href}>{c.detail}</p>)}
          <div className="flex flex-wrap gap-2">
            {selected.researchRequired===false ? <p>بحث التخرج غير مطلوب في هذا البرنامج.</p> :
              <InRoomAction className={btn} href={"/dashboard/program/"+encodeURIComponent(selected.id)+"?tab=thesis"} label="بحث التخرج والمناقشة"/>}
            <button className={btn} onClick={()=>choose("research",selected.id)}>اسأل عن خطة البحث</button>
          </div>
        </>}
      </>}
      {data?.admin && <div className="flex flex-wrap gap-2">
        <InRoomAction className={btn} href="/admin?tab=thesis" label="متابعة الرسائل"/>
        <InRoomAction className={btn} href="/admin?tab=academic-research" label="مراجعة الأبحاث"/>
      </div>}
      {data?.role==="SUPERVISOR" && <InRoomAction className={btn} href="/supervisor" label="متابعة طلابي"/>}
    </section>}
    {id!=="research-centre" && data?.cards.filter(c=>!c.completionId&&c.label===labels[id]&&(!program||c.programId===program)&&canOpenService(c.href)).map((c,i)=><button key={i} className={btn} onClick={()=>openService(c)}>{c.label} · {c.title} · {c.detail}</button>)}
    {id==="meetings" && data?.role==="STUDENT" && selected?.state==="active" && selected.humanSupervisor && <>
      {selected.lectures && selected.studyMode==="HUMAN_LECTURER" &&
        <button type="button" className={btn} onClick={()=>openService({
          href:"/campus/lectures/"+encodeURIComponent(selected.id)+"?view=meetings",
          label:"جدول اللقاءات · "+selected.title
        })}>عرض مواعيد البرنامج ودخول اللقاء المتاح · {selected.title}</button>}
      <MeetingOffice office={props.office} programId={selected.id}/>
      <Appointment key={selected.id} programId={selected.id} title={selected.title}/>
    </>}
    {id==="meetings" && data?.role==="SUPERVISOR" && <MeetingOffice office={props.office}/>}
    {id==="career"&&<Reception {...props}/>}
    {target&&!data?.staffSummary&&<div className="flex flex-wrap gap-3"><button className={btn} onClick={()=>choose(target[0])}>{target[1]}</button><InRoomAction className={btn} href={target[2]} label={target[3]}/></div>}
    {id==="research-centre"&&<button className={btn} onClick={()=>library("research")}>تصفّح الأبحاث المنشورة</button>}
    {!data?.staffSummary&&(id==="practice"||id==="lecture-hall")&&<>
      <div className="flex flex-wrap gap-2">
        <button className={btn} onClick={()=>choose("lecturer",selected?.id)}>اسأل المحاضر الافتراضي</button>
        <button className={btn} onClick={()=>library("unit")}>تصفّح شروح الوحدات في المكتبة</button>
      </div>
      {id==="lecture-hall" && selected?.lectures && selected.studyMode!=="AI_SELF_STUDY" &&
        <p className="text-sm">اختر اللقاء من جدولك. يظهر خيار الانضمام عند إتاحته. في لقاءات Zoom يمكنك رفع يدك من «التفاعلات» ثم انتظار إذن المحاضر بالكلام.</p>}
    </>}
  </dialog>;
}
