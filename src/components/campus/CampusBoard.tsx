"use client";
import {useEffect,useState} from "react";

import {forgetLectureSeat} from "./lecture-return";
import {CampusPeers} from "./CampusPeers";
import type {Social,Contact} from "../../lib/campus-layout";
import {Seats,useRoom} from "./CampusPresence";
import type {Person} from "./campus-seats";
import {Participation,Attendance,EmbeddedZoomScreen} from "./CampusJoin";
import {LectureHallStatusPill,lectureOfficialStatus} from "./LectureHallStatus";
type Sheet={text:string;ink:string[]};
type Room={canShare?:boolean;contact?:Contact;title:string;attendance?:string;people:Person[];join:string|null;early:boolean;live:boolean;manager:boolean;raised:boolean;board:Sheet|null;hands:{slot:string;name:string;text:string}[]};
const button="rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-50";
const path="/api/campus/board";
const blank:Sheet={text:"",ink:[]};

function Drawing({sheet,change}:{sheet:Sheet;change?:(next:Sheet)=>void}){
  function plot(e:React.PointerEvent<SVGSVGElement>,start:boolean){
    const el=e.currentTarget;
    if(!change||!e.isPrimary)return;
    if(start)el.setPointerCapture(e.pointerId);
    if(!el.hasPointerCapture(e.pointerId))return;
    const box=el.getBoundingClientRect();
    const x=Math.round((e.clientX-box.left)*800/box.width),y=Math.round((e.clientY-box.top)*300/box.height);
    if(x<0||x>800||y<0||y>300)return;
    const ink=sheet.ink.slice(),point=x+","+y;
    if(start)ink.push(point);
    else if(ink.length&&ink[ink.length-1].length<2990)ink[ink.length-1]+=" "+point;
    if(ink.length<=100&&ink.join("").length<30000)change({...sheet,ink});
  }
  return <div className="rounded-xl bg-[#113e36] p-3 text-white">
    <p className="whitespace-pre-wrap break-words">{sheet.text}</p>
    <svg className={change?"w-full touch-none cursor-crosshair":"w-full"} viewBox="0 0 800 300" aria-label="سبورة اللقاء" onPointerDown={e=>plot(e,true)} onPointerMove={e=>plot(e,false)}>
      {sheet.ink.map((points,i)=><polyline key={i} points={points} fill="none" stroke="#ffedc2" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>)}
    </svg>
  </div>;
}
function Session({id,programId,leave}:{id:string;programId:string;leave:()=>void}){
  const [zoom,connected]=useState(false);
  const [zoomOpen,setZoomOpen]=useState(false);
  const [zoomStatus,setZoomStatus]=useState("");
  const [draft,edit]=useState<Sheet>();
  const [question,type]=useState("");
  const [busy,lock]=useState(false);
  const [msg,tell]=useState("");
  const [revision,reload]=useState(0);
  const url=path+"?id="+encodeURIComponent(id)+(programId?"&programId="+encodeURIComponent(programId):"");
  const [gesture,pose]=useState("");
  const [social,share]=useState<Social>();
  const {room,choose,error,position,pendingSeat,seatNotice,notify}=useRoom<Room>(url,"lecture-hall",id,revision,gesture,zoom,social);
  const confirmed=room?.canShare===true;
  const embeddedAvailable=room?.join==="embedded";
  const showScreen=embeddedAvailable&&zoomOpen;
  if(!embeddedAvailable&&zoomOpen){
    setZoomOpen(false);
    setZoomStatus("");
  }
  useEffect(()=>{
    if(!social)return;
    const stop=()=>share(undefined);
    const hide=()=>{if(document.hidden)stop();};
    const lease=window.setTimeout(stop,confirmed&&!error?11000:0);
    document.addEventListener("visibilitychange",hide);
    window.addEventListener("pagehide",stop);
    return ()=>{clearTimeout(lease);document.removeEventListener("visibilitychange",hide);window.removeEventListener("pagehide",stop);};
  },[confirmed,error,social,room]);
  async function send(body:{action:string;[key:string]:unknown}){
    if(busy)return;
    lock(true);
    try{
      const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      if(!r.ok||!(await r.json()).ok)throw Error();
      tell("تم التحديث.");type("");if(body.action==="publish")edit(undefined);reload(v=>v+1);
    }catch{tell("تعذّر التأكيد، راجع الحالة قبل تكرار الطلب.");}
    finally{lock(false);}
  }
  const sheet=draft||room?.board||blank;
  return <section className="space-y-2">
    <button className="underline" onClick={leave}>مغادرة القاعة</button>
    <p role="status">{error||msg||"تتحدّث السبورة كل خمس ثوانٍ. فتحها لا يسجّل الحضور الرسمي."}</p>
    {!room&&error&&<button className={button} onClick={()=>reload(n=>n+1)}>إعادة محاولة الاتصال بالقاعة</button>}
    {room&&<>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">{room.title}</h4>
        <LectureHallStatusPill status={lectureOfficialStatus({ open: true, live: room.live, early: room.early })}/>
      </div>
      {!room.manager&&<p className="text-sm">{room.attendance==="PRESENT"?"اعتمد المحاضر حضورك":room.attendance==="ABSENT"?"سُجّل غيابك، راجع المحاضر":room.attendance==="JOINED"?"سُجّلت محاولة الانضمام بانتظار تأكيد المحاضر":"المقعد لا يسجّل حضورًا رسميًا"}</p>}
      <p>{room.early?"بانتظار الموعد · يمكنك الاستعداد والانضمام المبكر":room.live?"اللقاء جارٍ":"ضمن الموعد المحدّد"}</p>
      <Seats position={position} people={social?room.people:room.people.map(({seat,mine,teacher,signal,zoom})=>({seat,mine,teacher,signal,zoom}))} choose={choose} manager={room.manager} pendingSeat={pendingSeat} seatNotice={seatNotice} notify={notify}
        screen={showScreen?<EmbeddedZoomScreen id={id} connected={connected} onStatus={setZoomStatus}/>:undefined}/>
      {confirmed&&<CampusPeers url={url} people={room.people} social={social} contact={room.contact} share={share}/>}
      {!room.manager&&!room.raised&&<div className="flex flex-wrap gap-2">
        {Object.entries({writing:"تدوين الملاحظات",applause:"تصفيق",wave:"تحية"}).map(([key,label])=>
          <button className={button} key={key} aria-pressed={gesture===key} onClick={()=>pose(gesture===key?"":key)}>{gesture===key?"إيقاف · ":""}{label}</button>)}
      </div>}
      {room.join&&<Participation id={id} join={room.join} connected={connected}
        inRoom open={showScreen} onOpenChange={next=>{setZoomOpen(next);if(!next){connected(false);setZoomStatus("");}}} statusMessage={zoomStatus}/>}
      {room.manager&&<>
        <Attendance id={id}/>
        <p className="text-sm text-slate-600">القاعة تتبع موعد المحاضرة الرسمي. مغادرتك لا تغلقها للطلاب. إذا كنت تستضيف Zoom، أنهِ الفيديو من أدوات المضيف.</p>
      </>}
    </>}
    {room&&!room.early&&(room.manager?<fieldset className="space-y-2" disabled={busy}>
      <textarea className="w-full rounded-lg border p-2" maxLength={2200} placeholder="نص الشريحة للطلاب" value={sheet.text} onChange={e=>edit({...sheet,text:e.target.value})}/>
      <Drawing sheet={sheet} change={busy?undefined:edit}/>
      <button className={button} onClick={()=>void send({action:"publish",...sheet})}>نشر الشريحة والرسم للحاضرين</button>
      <button className="mx-3 underline" onClick={()=>edit({...sheet,ink:sheet.ink.slice(0,-1)})}>تراجع عن خط</button>
      <button className="underline" onClick={()=>edit(blank)}>شريحة فارغة</button>
      <p>طلبات الكلام · {room.hands.length}</p>
      {room.hands.map(h=><div key={h.slot} className="rounded-xl border bg-white p-2"><strong>{h.name}</strong><p className="break-words">{h.text}</p>
        <button className={button} onClick={()=>void send({action:"resolve",slot:h.slot})}>إنهاء الطلب</button></div>)}
    </fieldset>:<>
      {room.board?<Drawing sheet={room.board}/>:<p>بانتظار أول شريحة من المحاضر.</p>}
      {!room.raised&&<textarea value={question} maxLength={400} onChange={e=>type(e.target.value)} className="w-full rounded-lg border p-2" placeholder="سؤالك اختياري. يظهر مع اسمك للمحاضر والإدارة فقط."/>}
      <button disabled={busy} className={button} onClick={()=>void send(room.raised?{action:"lower"}:{action:"raise",text:question})}>{room.raised?"يدك مرفوعة · خفض اليد":"رفع اليد للمحاضر"}</button>
    </>)}
  </section>;
}

type Meeting={id:string;title:string;program:string;programId:string;lecturer:string;count:number;startsAt:string;endsAt:string;open:boolean;live:boolean};
export function useMeetings(programId:string,id:string,enabled=true){
  const [sessions,list]=useState<Meeting[]>();
  const [status,report]=useState("");
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    if(id||!enabled)return;
    const controller=new AbortController();
    let timer=0;
    async function sync(){
      try{
        const r=await fetch(programId?path+"?programId="+encodeURIComponent(programId):path,{cache:"no-store",signal:controller.signal});
        if(!r.ok)throw Error();
        const data=await r.json();
        if(controller.signal.aborted)return;
        const visible=data.sessions.filter((s:Meeting)=>!programId||s.programId===programId);
        list(visible);report(visible.length?"":"لا توجد محاضرة جارية أو على وشك البدء.");
      }catch{if(!controller.signal.aborted){list([]);report("تعذّر تحديث جدول اللقاءات. أعد المحاولة من زر عرض اللقاءات الجارية.");}}
      if(!controller.signal.aborted)timer=window.setTimeout(sync,15000);
    }
    void sync();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[id,programId,revision,enabled]);
  return {sessions:enabled?sessions?.filter(s=>!programId||s.programId===programId):undefined,report,status,refresh,list};
}
export function LectureDoor({enter}:{enter:(id:string,programId?:string)=>void}){
  const {sessions}=useMeetings("","");
  const meeting=sessions?.find(s=>s.open&&s.live)||sessions?.find(s=>s.open);
  if(!meeting)return null;
  return <button className="absolute inset-x-0 bottom-[32%] z-20 mx-auto w-fit max-w-[76%] rounded-xl border border-amber-200 bg-slate-950/90 px-3 py-2 text-xs text-white" onClick={()=>enter(meeting.id,meeting.programId)}>
    <b className="block truncate text-amber-200">{meeting.title} · {meeting.lecturer}</b>
    {!meeting.live?"تبدأ قريبًا":"ضمن الموعد"} · {meeting.count} في القاعة · دخول
  </button>;
}
export function CampusBoard({programId="",initial="",selectedSession,onSessionChange}:{programId?:string;initial?:string;selectedSession?:string;onSessionChange?:(id:string)=>void}){
  const [internalId,setInternalId]=useState(initial);
  const id=selectedSession!==undefined?selectedSession:internalId;
  const select=(next:string)=>{if(onSessionChange)onSessionChange(next);else setInternalId(next);};
  const {sessions,status,refresh,list}=useMeetings(programId,id);
  return <div className="space-y-2 rounded-xl border border-teal-300 p-3">
    <h3 className="font-bold">المحاضرات المباشرة · المقاعد والسبورة</h3>
    {id?<Session key={id} id={id} programId={programId} leave={()=>{forgetLectureSeat();select("");list(undefined);}}/>:<>
      <button className={button} onClick={()=>refresh(n=>n+1)}>عرض اللقاءات الجارية</button> {status}
      {sessions?.map(s=><article key={s.id} className="rounded-xl bg-slate-900 p-3 text-white">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{s.title} · {s.program}</strong>
          <LectureHallStatusPill status={lectureOfficialStatus(s)}/>
        </div>
        <p>{s.lecturer} · {new Date(s.startsAt).toLocaleTimeString("ar",{timeZone:"Asia/Gaza",hour:"2-digit",minute:"2-digit"})} بتوقيت غزة</p>
        {s.open?<><p>{!s.live?"يبدأ قريبًا":"ضمن الموعد"} · {s.count} طالبًا في القاعة</p>
        <button className={button} onClick={()=>select(s.id)}>دخول القاعة · {s.title}</button></>:<p>لم يُفتح فصل هذه الوحدة بعد.</p>}
      </article>)}
    </>}
  </div>;
}
