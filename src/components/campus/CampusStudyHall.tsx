"use client";
import {useEffect,useRef,useState} from "react";
import {StudyTasks} from "./StudyTasks";
import type {seating} from "./campus-seats";
import type {StudyKind} from "../../lib/campus-study";

type Reader={
  seat:number;mine:boolean;visit?:string;kind?:StudyKind;label?:string;
  name?:string;program?:string;title?:string;startedAt?:number;
};
type Hall={total:number;groups:{kind:string;label:string;count:number}[];people:Reader[]};
type Blocked={message:string;label?:string;href?:string};
const button="rounded-lg bg-teal-800 px-3 py-2 font-bold text-white disabled:opacity-50";
const directions:Record<string,string>={ArrowUp:"forward",ArrowDown:"back",ArrowLeft:"left",ArrowRight:"right"};

export function StudyRoom({close,programId,today,onActivitySaved}:{today?:React.ReactNode;close:()=>void;programId?:string;onActivitySaved?:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const modal=ref.current;
    modal?.showModal();
    return ()=>modal?.close();
  },[]);
  return <dialog data-campus-window="room" ref={ref} dir="rtl" onCancel={close} aria-label="قاعة المذاكرة"
    className="m-auto max-h-[93dvh] w-[min(96vw,940px)] overflow-auto rounded-2xl bg-[#10253c] p-2 text-white backdrop:bg-black/75">
    <header className="sticky top-0 z-10 flex items-center justify-between bg-[#10253c] p-2">
      <strong className="text-amber-200">الطابق الثاني · قاعة المذاكرة</strong>
      <button className={button} onClick={close}>العودة للمقر ×</button>
    </header>
    {today}
    {programId && <StudyTasks key={programId} programId={programId} onActivitySaved={onActivitySaved}/>}
    <CampusStudyHall/>
  </dialog>;
}

function RoomView({people,offset,pick}:{people:Reader[];offset:number;pick:(p:Reader)=>void}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const stage=useRef<ReturnType<typeof seating>|null>(null);
  const select=useRef<(n:number)=>void>(()=>{});
  const [failed,fallback]=useState(()=>typeof WebGL2RenderingContext==="undefined");
  const [ready,show]=useState(false);
  const [walking,walk]=useState(false);
  useEffect(()=>{
    select.current=n=>{const p=people.find(p=>p.seat===n);if(p)pick(p);};
  },[people,pick]);
  useEffect(()=>{
    if(failed)return;
    let active=true;
    const el=canvas.current!;
    const fail=()=>{if(active)fallback(true);};
    el.addEventListener("webglcontextlost",fail);
    void import("./campus-seats").then(({seating})=>{
      if(!active)return;
      stage.current=seating(el,n=>select.current(n),fail,undefined,true);
      show(true);
    }).catch(fail);
    return ()=>{active=false;el.removeEventListener("webglcontextlost",fail);stage.current?.dispose();stage.current=null;};
  },[failed]);
  useEffect(()=>{
    if(!ready)return;
    stage.current?.draw(people.map(p=>({
      seat:p.seat,mine:p.mine,teacher:false,zoom:false,caption:p.name||"مقعد "+p.seat,
      signal:p.kind==="assignment"||p.kind==="exam"?"writing":"reading",
    })),offset);
  },[ready,people,offset]);
  useEffect(()=>{
    const stop=()=>stage.current?.move("");
    if(!walking||failed)return;
    const key=(e:KeyboardEvent)=>{
      if(!directions[e.key])return;
      e.preventDefault();e.stopPropagation();
      stage.current?.move(e.type==="keydown"?directions[e.key]:"");
    };
    window.addEventListener("keydown",key,true);window.addEventListener("keyup",key,true);
    window.addEventListener("blur",stop);
    return ()=>{stop();window.removeEventListener("keydown",key,true);window.removeEventListener("keyup",key,true);window.removeEventListener("blur",stop);};
  },[walking,failed]);
  if(failed)return <p>العرض الخفيف · اختر المقعد من القائمة أدناه.</p>;
  return <>
    <canvas ref={canvas} className="block w-full rounded-xl" aria-label="اختر شخصية أو مقعدًا من مشهد المذاكرة"/>
    <div className="flex flex-wrap items-center gap-2">
      <button className={button} disabled={!ready} onClick={()=>{stage.current?.walk(!walking);walk(!walking);}}>{walking?"عرض القاعة":"تجوّل بين الطلاب"}</button>
      {walking&&<>
        {Object.entries({forward:"↑ أمام",back:"↓ خلف",right:"→ يمين",left:"← يسار"}).map(([key,text])=>
          <button key={key} className={button+" touch-none select-none"} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);stage.current?.move(key);}}
            onLostPointerCapture={()=>stage.current?.move("")} onBlur={()=>stage.current?.move("")}>{text}</button>)}
        <span>استخدم الأسهم أو اضغط مطوّلًا للسير.</span>
      </>}
    </div>
  </>;
}

function Roster({hall}:{hall:Hall}){
  const [selection,select]=useState("");
  const [page,turn]=useState(0);
  const pages=[...new Set(hall.people.map(p=>Math.floor((p.seat-1)/24)))].sort((a,b)=>a-b);
  const current=pages.includes(page)?page:pages[0]??0;
  const offset=current*24;
  const people=hall.people.filter(p=>p.seat>offset&&p.seat<=offset+24);
  // Resolve against the latest authorized snapshot. A replacement in the
  // same seat must never inherit the previous occupant's detail card.
  const key=(p:Reader)=>p.visit||"anonymous-"+p.seat;
  const picked=people.find(p=>key(p)===selection);
  function pick(p:Reader){select(key(p));}
  return <>
    <div className="flex flex-wrap justify-between gap-2">
      <b>قاعة المذاكرة · الموجودون الآن {hall.total}</b>
      <span className="text-teal-200">{hall.groups.map(g=>g.label+" "+g.count).join(" · ")}</span>
    </div>
    <RoomView people={people} offset={offset} pick={pick}/>
    {picked&&<div role="status" className="rounded-lg border border-amber-300/50 bg-white/10 p-3">
      {picked.name?<><p><b>{picked.name}</b> · {picked.program}</p>
        <p>{picked.label} · {picked.title}</p>
        {picked.startedAt?<p>بداية النشاط {new Date(picked.startedAt).toLocaleTimeString("ar",{timeZone:"Asia/Gaza"})} بتوقيت غزة</p>:null}</>:
        <p>مقعد {picked.seat} · تفاصيل الزميل خاصة.</p>}
    </div>}
    {pages.length>1&&<label>مجموعة المقاعد <select className="rounded bg-white p-2 text-slate-900" value={current} onChange={e=>{select("");turn(Number(e.target.value));}}>
      {pages.map(p=><option value={p} key={p}>{p*24+1} – {p*24+24}</option>)}
    </select></label>}
    {!people.length?<p>لا يوجد طلاب في قاعة المذاكرة الآن.</p>:<p>اختر الشخصية أو رقم المقعد لعرض التفاصيل المتاحة لك.</p>}
    <div className="flex flex-wrap gap-2">
      {people.map(p=><button key={key(p)} type="button" onClick={()=>pick(p)} aria-pressed={picked===p}
        className={button+(p.mine||picked===p?" ring-2 ring-amber-300":"")}>مقعد {p.seat}{p.name?" · "+p.name:""}</button>)}
    </div>
  </>;
}

export default function CampusStudyHall(){
  const [hall,setHall]=useState<Hall>();
  const [error,report]=useState("");
  const [blocked,setBlocked]=useState<Blocked>();
  useEffect(()=>{
    let active=true,timer=0,stop=false;
    let request:AbortController|undefined;
    function reset(){
      clearTimeout(timer);request?.abort();
      if(active)setHall(undefined);
    }
    async function load(){
      if(!active||document.hidden)return;
      const controller=new AbortController();
      request=controller;
      const timeout=window.setTimeout(()=>controller.abort(),8000);
      try{
        const r=await fetch("/api/campus/study",{cache:"no-store",signal:controller.signal});
        const value=await r.json();
        if(!active||controller!==request||document.hidden)return;
        if(!r.ok){setHall(undefined);
          if(value.code==="GRADUATED"&&value.action){stop=true;report("");setBlocked({message:value.error,label:value.action.label,href:value.action.href});}
          else report(value.error||"تعذّر فتح القاعة.");
          return;}
        report("");setHall(value);
      }catch{
        if(active&&controller===request){setHall(undefined);report("انقطع التحديث، نحاول مجددًا.");}
      }finally{
        clearTimeout(timeout);
        if(active&&!stop&&request===controller&&!document.hidden)timer=window.setTimeout(load,10000);
      }
    }
    function visibility(){reset();if(!document.hidden)void load();}
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("pagehide",reset);
    window.addEventListener("pageshow",visibility);
    void load();
    return ()=>{active=false;reset();document.removeEventListener("visibilitychange",visibility);window.removeEventListener("pagehide",reset);window.removeEventListener("pageshow",visibility);};
  },[]);
  return <section dir="rtl" className="space-y-3 rounded-xl bg-[#10253c] p-3 text-sm text-white" aria-label="قاعة المذاكرة">
    {blocked?<div role="alert" className="space-y-3 rounded-lg border border-amber-300/50 bg-white/10 p-4">
      <p className="leading-7 text-amber-100">{blocked.message}</p>
      <p>إن كنت ترغب الانتقال لقاعة الخريجين فاضغط الزر التالي:</p>
      {blocked.href&&<a className={button+" inline-block"} href={blocked.href}>{blocked.label}</a>}
    </div>:error?<p role="alert" className="text-amber-200">{error}</p>:hall?<Roster hall={hall}/>:<p>جارٍ تحديث المقاعد…</p>}
    <p className="text-xs leading-5 text-slate-300">حركة صفحات الدراسة تقديرية. يتوقف العرض بعد دقيقتين من الخمول أو عند إخفاء الصفحة. ينتهي الظهور بعد ٣٥ ثانية من آخر تحديث إذا انقطع الاتصال. لا يؤثر في الحضور الرسمي أو الدرجات.</p>
  </section>;
}
