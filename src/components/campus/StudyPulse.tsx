"use client";
import {useEffect,useRef,useState,type ReactNode} from "react";
import type {StudyKind} from "@/lib/campus-study";

const idleMs=120000;
const events=["pointerdown","keydown","scroll","touchmove","input"] as const;

// Send only the resource identifier. No keystrokes, answers, or input values.
export default function StudyPulse({kind,id,silent=false}:{kind:StudyKind;id:string;silent?:boolean}){
  useEffect(()=>{
    if(!id||!globalThis.crypto?.randomUUID)return;
    const tab=crypto.randomUUID();
    let last=Date.now(),present=false,closed=false,running=false,departed=false;
    let timer=0;
    const send=(action:"pulse"|"leave")=>fetch("/api/campus/study",{
      method:"POST",cache:"no-store",keepalive:true,headers:{"content-type":"application/json"},
      body:JSON.stringify({tab,action,kind,activityId:id}),
    });
    const visible=()=>!closed&&!departed&&!document.hidden&&Date.now()-last<idleMs;
    function leave(){
      if(!present)return;
      present=false;
      void send("leave").catch(()=>null);
    }
    async function ping(){
      if(!visible()){leave();return;}
      if(running)return;
      running=true;present=true;
      try{
        const r=await send("pulse");
        if(!visible()){
          // A slow POST may have committed after the first leave.
          if(r.ok)void send("leave").catch(()=>null);
          present=false;
        }
      }catch{/* Offline seats also expire server-side. */}
      finally{running=false;}
    }
    function touch(){
      if(document.hidden||departed)return;
      last=Date.now();
      if(!present)void ping();
    }
    function visibility(){if(document.hidden)leave();else touch();}
    function hide(){departed=true;leave();}
    function show(){departed=false;touch();}
    timer=window.setInterval(()=>void ping(),15000);
    for(const event of events)document.addEventListener(event,touch,{capture:true,passive:true});
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",show);
    document.addEventListener("visibilitychange",visibility);
    void ping();
    return ()=>{
      closed=true;clearInterval(timer);
      for(const event of events)document.removeEventListener(event,touch,true);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",show);
      document.removeEventListener("visibilitychange",visibility);
      leave();
    };
  },[kind,id]);
  return silent?null:<StudyNotice/>;
}

function StudyNotice(){
  return <small dir="rtl" className="block rounded-lg bg-teal-50 px-3 py-1 text-xs text-teal-900">
    قد يظهر اسمك وبرنامجك والنشاط المفتوح ووقت بدئه للإدارة ومشرفك المكلّف في قاعة المذاكرة. لا تُعرض إجاباتك أو درجاتك.
  </small>;
}

// State belongs to the mounted tab and program, never to the entire dashboard.
export function StudySelection({kind,children}:{kind:"assignment"|"reading";children:ReactNode}){
  const root=useRef<HTMLDivElement>(null);
  const [selected,select]=useState("");
  useEffect(()=>{
    const el=root.current;
    if(!el)return;
    function choose(e:Event){
      if(!(e.target instanceof Element))return;
      const target=e.target.closest<HTMLElement>("[data-study]");
      select(target?.dataset.study||"");
    }
    // Once a selected card leaves the viewport, scrolling elsewhere on
    // the dashboard must not keep it active.
    const card=selected?[...el.querySelectorAll<HTMLElement>("[data-study]")].find(n=>n.dataset.study===selected):undefined;
    const viewport=card&&typeof IntersectionObserver!=="undefined"?new IntersectionObserver(entries=>{
      if(entries.some(entry=>!entry.isIntersecting))select(current=>current===selected?"":current);
    }):undefined;
    if(card)viewport?.observe(card);
    const observer=new MutationObserver(()=>{
      if(selected&&![...el.querySelectorAll<HTMLElement>("[data-study]")].some(n=>n.dataset.study===selected))select("");
    });
    observer.observe(el,{subtree:true,childList:true,attributes:true,attributeFilter:["data-study"]});
    el.addEventListener("focusin",choose);
    el.addEventListener("pointerdown",choose);
    return ()=>{viewport?.disconnect();observer.disconnect();el.removeEventListener("focusin",choose);el.removeEventListener("pointerdown",choose);};
  },[selected]);
  return <div ref={root}>
    <StudyNotice/>
    {selected&&<StudyPulse silent kind={kind} id={selected}/>}
    {children}
  </div>;
}

export function StudyBook({id,title}:{id:string;title:string}){
  const [open,toggle]=useState(false);
  const [loaded,ready]=useState(false);
  return <details name="study-book" onToggle={e=>{ready(false);toggle(e.currentTarget.open);}}>
    <summary className="mt-2 w-full rounded-lg border border-teal-700 p-2 text-sm font-bold text-teal-800"
      >{open?"إغلاق العارض":"قراءة داخل البوابة"}</summary>
    {open&&<div className="mt-2">
      <iframe title={title} className="h-[60dvh] w-full rounded-lg border" src={'/api/books/'+encodeURIComponent(id)+'/download'} onLoad={()=>ready(true)}/>
      {loaded&&<StudyPulse kind="book" id={id}/>}
      <p className="text-xs">إذا لم يظهر الملف استخدم زر فتح / تحميل الكتاب.</p>
    </div>}
  </details>;
}
