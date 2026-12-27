"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {InRoomAction} from "./CampusService";
const btn="rounded-lg bg-teal-800 px-3 py-2 text-sm text-white disabled:opacity-50";
export function LectureHelp(){
  return <InRoomAction href="/contact" label="طلب مساعدة داخل المقر" className="inline-flex min-h-11 items-center rounded-lg bg-teal-800 px-3 text-sm text-white"/>;
}

// External-link providers have no academy embed. Do not join until explicitly requested.
export function ExternalMeeting({children}:{children:ReactNode}){
  return <div className="max-w-full space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900">
    <p>هذا اللقاء مُعدّ برابط خارجي، ولا يتوفر له بث داخل السبورة. اعتماد الحضور بيد المحاضر.</p>
    <LectureHelp/>
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-bold">خيارات الانضمام خارج المقر</summary>
      {children}
    </details>
  </div>;
}

export type LectureJoinMode = "embedded" | "external";
export function lectureJoinMode(join:string):LectureJoinMode{
  return join==="embedded"?"embedded":"external";
}

export function zoomConnectionNotice(connected:boolean,state?:string){
  if(connected)return "أبلغ Zoom عن الاتصال. اعتماد الحضور بيد المحاضر.";
  if(state==="waiting")return "أنت في غرفة انتظار Zoom بانتظار سماح المضيف. انتظار الدخول لا يسجّل حضورًا رسميًا.";
  if(state==="left")return "أُغلقت شاشة Zoom وعُدت إلى مقعدك داخل القاعة. اعتماد الحضور بيد المحاضر.";
  if(state==="reconnecting")return "جارٍ إعادة الاتصال بـ Zoom. إعادة الاتصال لا تسجّل حضورًا؛ اعتماد الحضور بيد المحاضر.";
  if(state==="failed")return "تعذّر الاتصال بـ Zoom. فشل الدخول لا يسجّل حضورًا رسميًا.";
  return "انتهى اتصال Zoom. اعتماد الحضور بيد المحاضر.";
}

export function EmbeddedZoomScreen({
  id,
  connected,
  onStatus,
  startOnLoad=true,
  className="h-full w-full border-0 bg-white",
}:{
  id:string;
  connected:(v:boolean)=>void;
  onStatus?:(message:string)=>void;
  startOnLoad?:boolean;
  className?:string;
}){
  const frame=useRef<HTMLIFrameElement>(null);
  const requested=useRef(startOnLoad);
  const onStatusRef=useRef(onStatus);
  const [frameReady,setFrameReady]=useState(false);
  useEffect(()=>{onStatusRef.current=onStatus;},[onStatus]);
  useEffect(()=>{
    function receive(e:MessageEvent){
      if(!frame.current||e.origin!==location.origin||e.source!==frame.current.contentWindow||e.data?.id!==id)return;
      if(e.data.type==="campus-zoom"){
        setFrameReady(true);
        const ok=e.data.connected===true;
        const state=typeof e.data.state==="string"?e.data.state:undefined;
        connected(ok);
        onStatusRef.current?.(zoomConnectionNotice(ok,state));
        if(state==="left"){
          window.dispatchEvent(new CustomEvent("campus-zoom-close",{detail:{id}}));
        }
      }
    }
    window.addEventListener("message",receive);
    return ()=>{window.removeEventListener("message",receive);connected(false);};
  },[id,connected]);
  return <div className="relative h-full w-full">
    {!frameReady&&<div role="status" className="pointer-events-none absolute inset-x-0 top-0 z-10 bg-slate-900/90 px-3 py-1.5 text-center text-xs font-bold text-amber-100">جارٍ تحميل شاشة قاعة Zoom داخل المقر…</div>}
    <iframe ref={frame} src={"/lecture-room/"+encodeURIComponent(id)} title="لقاء Zoom المباشر"
      allow="camera 'self'; microphone 'self'; fullscreen 'self'; display-capture 'self'" allowFullScreen
      onLoad={()=>{setFrameReady(true);if(requested.current){requested.current=false;frame.current?.contentWindow?.postMessage({type:"campus-start",id},location.origin);}}}
      className={className}/>
  </div>;
}

export function Participation({
  id,
  join,
  connected,
  inRoom=false,
  open:controlledOpen,
  onOpenChange,
  statusMessage,
}:{
  id:string;
  join:string;
  connected:(v:boolean)=>void;
  inRoom?:boolean;
  open?:boolean;
  onOpenChange?:(open:boolean)=>void;
  statusMessage?:string;
}){
  const [open,display]=useState(false);
  const [busy,lock]=useState(false);
  const [msg,tell]=useState("");
  const mode=lectureJoinMode(join);
  const isOpen=controlledOpen??open;
  const setOpenRef=useRef<(next:boolean)=>void>(()=>{});
  const setOpen=(next:boolean)=>{if(onOpenChange)onOpenChange(next);else display(next);};
  useEffect(()=>{setOpenRef.current=(next:boolean)=>{if(onOpenChange)onOpenChange(next);else display(next);};},[onOpenChange]);
  useEffect(()=>{
    if(!isOpen)return;
    const onClose=(e:Event)=>{
      const detail=(e as CustomEvent<{id?:string}>).detail;
      if(detail?.id===id){
        connected(false);
        setOpenRef.current(false);
        tell(zoomConnectionNotice(false,"left"));
      }
    };
    window.addEventListener("campus-zoom-close",onClose);
    return ()=>window.removeEventListener("campus-zoom-close",onClose);
  },[id,isOpen,connected]);
  async function participate(){
    if(busy)return;
    if(mode==="embedded"){if(!isOpen)setOpen(true);return;}
    const tab=window.open("about:blank","_blank");
    if(!tab){tell("اسمح بفتح تبويب اللقاء وأعد المحاولة.");return;}
    tab.opener=null;
    lock(true);tell("");
    try{
      const r=await fetch("/api/my/lectures/"+encodeURIComponent(id)+"/join",{method:"POST",cache:"no-store",redirect:"error"});
      const data=await r.json();
      if(!r.ok)throw Error(data.error||"تعذّر الانضمام.");
      const url=new URL(data.meetingUrl);
      if(url.protocol!=="https:"||data.zoomSdk||data.provider==="ZOOM"||tab.closed)throw Error("تغيّر إعداد اللقاء. حدّث القاعة.");
      tab.location.replace(url.href);
      tell("فُتح رابط اللقاء. يتحقّق المحاضر من الحضور."+(data.meetingPasscode?" رمز الدخول "+data.meetingPasscode:""));
    }catch(e){tab.close();tell(e instanceof Error?e.message:"تعذّر فتح اللقاء.");}
    finally{lock(false);}
  }
  if(mode!=="embedded")return <ExternalMeeting>
    <button type="button" disabled={busy} className={btn+" min-h-11"} onClick={()=>void participate()}>فتح اللقاء في تبويب جديد ↗</button>
    <p role="status">{msg}</p>
  </ExternalMeeting>;
  return <div className="my-2 space-y-2">
    {!isOpen?<>
      <button type="button" disabled={busy} className={btn} onClick={()=>void participate()}>بدء المشاركة عبر Zoom</button>
      {inRoom&&<p className="text-xs text-slate-600">يُعرض البث على شاشة القاعة بعد البدء دون تشغيل تلقائي للصوت أو الكاميرا.</p>}
    </>:<>
      {!inRoom&&<EmbeddedZoomScreen id={id} connected={connected} onStatus={tell} className="h-[62dvh] w-full rounded-xl border bg-white"/>}
      <button type="button" className={btn} onClick={()=>{connected(false);setOpen(false);tell("");}}>إغلاق Zoom والعودة للمقاعد</button>{" "}
      <a className="underline" href={"/lecture-room/"+encodeURIComponent(id)} target="_blank" rel="noopener noreferrer">فتح القاعة في تبويب مستقل</a>
    </>}
    <p role="status">{statusMessage||msg}</p>
  </div>;
}

type Roster={enrolledStudents:{id:string;name:string}[];attendances:{userId:string;status:string}[]};
export function Attendance({id}:{id:string}){
  const [data,show]=useState<Roster>();
  const [message,tell]=useState("");
  const [busy,lock]=useState(false);
  const inFlight=useRef(false);
  const url="/api/admin/lectures/sessions/"+encodeURIComponent(id)+"/attendance";
  async function fetchRoster():Promise<Roster>{
    const r=await fetch(url,{cache:"no-store"});
    if(!r.ok)throw Error("roster");
    const roster=await r.json() as Roster;
    if(!Array.isArray(roster?.enrolledStudents)||!Array.isArray(roster?.attendances))throw Error("roster");
    return roster;
  }
  async function load(userId?:string,status?:string){
    if(inFlight.current)return;
    inFlight.current=true;
    lock(true);tell("");
    try{
      if(userId&&status){
        let patchFailed=false;
        try{
          const saved=await fetch(url,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({userId,status})});
          if(!saved.ok)patchFailed=true;
        }catch{patchFailed=true;}
        const fresh=await fetchRoster();
        show(fresh);
        const persisted=fresh.attendances.find(a=>a.userId===userId)?.status===status;
        if(!patchFailed){
          tell("حُدّث سجل الحضور الرسمي.");
        }else if(persisted){
          tell("تبيّن بعد التحقق من السجل الرسمي أن الحالة محفوظة بالفعل؛ لم يُكرَّر الإرسال.");
        }else{
          tell("تعذّر حفظ التحديث في السجل الرسمي. راجع الحالة الظاهرة قبل إعادة المحاولة.");
        }
        return;
      }
      show(await fetchRoster());
    }catch{show(undefined);tell("تعذّر التحقق من السجل الرسمي. حدّث السجل قبل تكرار العملية.");}
    finally{inFlight.current=false;lock(false);}
  }
  return <details className="rounded-xl border p-2">
    <summary>سجل الحضور الرسمي · للمحاضر والإدارة</summary>
    <button className={btn} disabled={busy} onClick={()=>void load()}>عرض وتحديث السجل</button>
    <p role="status">{message}</p>
    {data?.enrolledStudents.map(s=>{
      const state=data.attendances.find(a=>a.userId===s.id)?.status;
      return <div key={s.id} className="my-2 flex flex-wrap items-center gap-2">
        <span>{s.name} · {state==="PRESENT"?"حاضر":state==="ABSENT"?"غائب":state==="JOINED"?"حاول الانضمام":"لم يسجّل محاولة"}</span>
        {["PRESENT","ABSENT"].map(value=>{
          const label=value==="PRESENT"?"حاضر":"غائب";
          return <button key={value} disabled={busy||state===value} className={btn} onClick={()=>{
            if(window.confirm("اعتماد "+s.name+" · "+label+"؟"))void load(s.id,value);
          }}>{label}</button>;
        })}
      </div>;
    })}
  </details>;
}
