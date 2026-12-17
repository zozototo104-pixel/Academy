"use client";
import {useEffect,useState} from "react";

type Sheet={text:string;ink:string[]};
type Room={manager:boolean;raised:boolean;board:Sheet|null;hands:{slot:string;name:string;text:string}[]};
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
function Session({id,leave}:{id:string;leave:()=>void}){
  const [room,show]=useState<Room>();
  const [draft,edit]=useState<Sheet>();
  const [question,type]=useState("");
  const [busy,lock]=useState(false);
  const [msg,tell]=useState("");
  const [revision,reload]=useState(0);
  const url=path+"?id="+encodeURIComponent(id);
  useEffect(()=>{
    const controller=new AbortController();
    let timer=0;
    const sync=async()=>{
      try{
        const r=await fetch(url,{cache:"no-store",signal:controller.signal});
        if(!r.ok)throw Error();
        const state=await r.json();
        if(!controller.signal.aborted)show(state);
      }catch{
        if(!controller.signal.aborted){show(undefined);tell("انقطع التحديث أو انتهى اللقاء. ارجع إلى قائمة المحاضرات.");}
      }
      if(!controller.signal.aborted)timer=window.setTimeout(sync,5000);
    };
    void sync();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[url,revision]);
  async function send(body:object){
    if(busy)return;
    lock(true);
    try{
      const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      if(!r.ok||!(await r.json()).ok)throw Error();
      tell("تم التحديث.");type("");edit(undefined);reload(v=>v+1);
    }catch{tell("تعذّر التأكيد، راجع الحالة قبل تكرار الطلب.");}
    finally{lock(false);}
  }
  const sheet=draft||room?.board||blank;
  return <section className="space-y-2">
    <button className="underline" onClick={leave}>مغادرة السبورة</button>
    <p role="status">{msg||"تتحدّث السبورة كل خمس ثوانٍ. فتحها لا يسجّل الحضور الرسمي."}</p>
    {room&&(room.manager?<fieldset className="space-y-2" disabled={busy}>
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

export function CampusBoard(){
  const [sessions,list]=useState<{id:string;title:string}[]>();
  const [id,select]=useState("");
  const [status,report]=useState("");
  async function refresh(){
    report("جارٍ التحقق…");
    try{
      const r=await fetch(path,{cache:"no-store"});
      if(!r.ok)throw Error();
      const data=await r.json();
      list(data.sessions);report(data.sessions.length?"":"لا توجد محاضرة متاحة الآن.");
    }catch{report("لم تتوفر سبورة لحسابك. تحقّق من الدخول وإتاحة المحاضرات.");}
  }
  return <div className="space-y-2 rounded-xl border border-teal-300 p-3">
    <h3 className="font-bold">السبورة المشتركة وطلبات الكلام</h3>
    {id?<Session key={id} id={id} leave={()=>{select("");void refresh();}}/>:<>
      <button className={button} onClick={()=>void refresh()}>عرض اللقاءات الجارية</button> {status}
      {sessions?.map(s=><button key={s.id} className={button+" mx-1"} onClick={()=>select(s.id)}>{s.title}</button>)}
    </>}
  </div>;
}
