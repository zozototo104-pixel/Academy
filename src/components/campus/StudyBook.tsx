"use client";
import {unitSection} from "@/lib/reading-mark"
import {StudySave,type SavedWork} from "@/components/aact/StudySave"

import {useEffect, useRef, useState} from "react";
import StudyPulse from "./StudyPulse";
import type {seating} from "./campus-seats";
import ProgramPdf from "./ProgramPdf";
type Source={id:string;title:string;hasFile:boolean;isUnitSource?:boolean};
type UnitData = { books?:Source[]; bookmark?:SavedWork; archiveMode?: string | null; program: {id:string}; unit: {id:string; title:string; content:{heading:string;body:string}[]} };
import {api} from "@/lib/store";

const control="min-h-11 rounded-xl bg-teal-800 px-3 text-sm font-bold text-white disabled:opacity-50";

// A private close-up, independent of the live roster. Only StudyPulse publishes activity.
export function ReadingDesk({reading,turn,lecture=false}:{reading:boolean;turn:number;lecture?:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const stage=useRef<ReturnType<typeof seating>|null>(null);
  useEffect(()=>{if(turn)stage.current?.flipPage(turn)},[turn]);
  const watching=lecture && !reading;
  const watchRef=useRef(watching);
  useEffect(()=>{
    watchRef.current=watching;
    stage.current?.lookAtBoard(watching);
  },[watching]);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const el=canvas.current;
    if(!el)return;
    let active=true;
    let scene:ReturnType<typeof seating>|undefined;
    const fallback=()=>{if(active)fail(true)};
    el.addEventListener("webglcontextlost",fallback);
    void import("./campus-seats").then(({seating})=>{
      if(!active)return;
      scene=seating(el,()=>{},fallback,undefined,true);
      scene.focusReader();
      if(watchRef.current)scene.lookAtBoard(true);
      stage.current=scene;
    }).catch(fallback);
    return ()=>{stage.current=null;active=false;el.removeEventListener("webglcontextlost",fallback);scene?.dispose()};
  },[]);
  return <div className="relative overflow-hidden rounded-xl bg-[#152e41]">
    {!failed && <canvas ref={canvas} aria-label={watching?"طالب جالس أمام سبورة المحاضرات":"طالب جالس إلى مكتبه في قاعة المذاكرة"} className="pointer-events-none mx-auto block max-h-[24dvh] w-full object-contain"/>}
    <p className={failed?"p-3 text-white":"absolute bottom-1 right-2 rounded-lg bg-slate-950/80 px-3 py-1 text-white"}>
      {watching?"مقعد المشاهدة · التسجيل لا يعتمد الحضور":reading?"مكتب القراءة":"جلست إلى مكتبك · اختر ما تريد دراسته"}
    </p>
  </div>
}

export function StudyBook(props:Parameters<typeof UnitReader>[0]){
  return <UnitReader key={JSON.stringify([props.programId,props.id])} {...props}/>
}

function UnitReader({programId,id,close,full,onTurn,onProgressSaved,closeLabel="العودة للخطة"}:{onTurn:(delta:number)=>void;onProgressSaved?:()=>void;programId:string;id:string;close:()=>void;full?:()=>void;closeLabel?:string}) {
  const [source,select]=useState<Source>();
  const [data,set]=useState<UnitData>();
  const [error,report]=useState("");
  const [zoom,resize]=useState(18);
  const [query,search]=useState("");
  const submitting=useRef(false);
  const [page,turn]=useState(0);
  const [saving,busy]=useState(false);
  const [saved,done]=useState(false);
  const [notice,setNotice]=useState("");
  const leaf=useRef<HTMLElement>(null);
  const direction=useRef(0);
  const start=useRef<{x:number;y:number} | null>(null);
  useEffect(()=>{
    const abort=new AbortController();
    void api<UnitData>("/api/unit?id="+encodeURIComponent(id)+"&bookmark=1",{signal:abort.signal}).then(value=>{
      if(abort.signal.aborted)return;
      if(value.program.id!==programId || value.unit.id!==id || value.archiveMode)
        return report("تغيّرت إتاحة الوحدة لهذا البرنامج. ارجع لتحديث خطتك.");
      turn(unitSection(value.bookmark?.value,value.unit.content.length));
      set(value);
    }).catch(e=>{if(!abort.signal.aborted)report(e.message||"تعذّر فتح الوحدة.")});
    return ()=>abort.abort();
  },[id,programId]);
  const files=data?.books?.filter(b=>b.hasFile)??[];
  const original=files.find(b=>b.isUnitSource)
  const others=files.filter(b=>!b.isUnitSource)
  const pages=data?.unit.content ?? [];
  const section=pages[page];
  function flip(delta:number) {
    if(!section || page+delta<0 || page+delta>=pages.length)return;
    direction.current=Math.sign(delta);
    turn(page+delta);
    if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)onTurn(Math.sign(delta));
  }
  useEffect(()=>{
    if(!direction.current||window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    const motion=leaf.current?.animate([
      {transform:"perspective(900px) rotateY("+direction.current*65+"deg)",opacity:.55},
      {transform:"perspective(900px) rotateY(0deg)",opacity:1},
    ],{duration:420,easing:"ease-out"});
    return ()=>motion?.cancel();
  },[page]);
  async function complete(){
    if(!data||submitting.current||saved)return;
    submitting.current=true;
    busy(true);report("");setNotice("");
    try{
      const res=await fetch("/api/progress",{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({programId,unitId:id})});
      if(!res.ok){
        const payload=await res.json().catch(()=>null) as {error?:string}|null;
        throw new Error(payload?.error||"تعذّر حفظ الإكمال.");
      }
      done(true);
      setNotice("تم حفظ إكمال الوحدة في سجلك الرسمي.");
      onProgressSaved?.();
    }catch(e){
      try{
        const official=await api<{completedUnits?:string[];units?:{id:string;completed?:boolean}[]}>("/api/progress?programId="+encodeURIComponent(programId));
        if(official.completedUnits?.includes(id) || official.units?.some(u=>u.id===id && u.completed===true)){
          done(true);
          setNotice("تبيّن بعد التحقق من السجل الرسمي أن إكمال الوحدة محفوظ بالفعل.");
          onProgressSaved?.();
          return;
        }
      }catch{/* keep original save error below */}
      report(e instanceof Error?e.message:"تعذّر حفظ الإكمال.");
    }
    finally{submitting.current=false;busy(false)}
  }
  return <>
  {source&& <div className="min-w-0 space-y-2">
    <button type="button" className={control} onClick={()=>select(undefined)}>العودة إلى نص الوحدة</button>
    <ProgramPdf key={source.id} id={source.id} title={source.title} onTurn={onTurn}><StudyPulse kind="book" id={source.id}/></ProgramPdf>
  </div>}
  <div hidden={!!source} className="space-y-2 rounded-xl bg-[#583726] p-2">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <button className={control} onClick={close}>{closeLabel}</button>
      <strong className="text-amber-100">{data?.unit.title}</strong>
      {full && <button className={control} onClick={full}>الوحدة كاملة ومرفقاتها</button>}
    </header>
    {original&&<button type="button" className={control} onClick={()=>select(original)}>الكتاب الأصلي · {original.title}</button>}
    {!!others.length&&<details className="rounded-lg bg-amber-50 p-2 text-slate-900">
      <summary className="min-h-11 cursor-pointer py-2 font-bold">كتب البرنامج المتاحة ({others.length})</summary>
      {others.map(item=><button type="button" className="block min-h-11 w-full border-t text-right text-teal-900" key={item.id} onClick={()=>select(item)}>{item.title}</button>)}
    </details>}
    {error && <p role="alert" className="bg-white p-2">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-teal-900 p-2 text-white">{notice}</p>}
    {!data&&!error&&<p role="status" className="text-white">جارٍ فتح الكتاب…</p>}
    {data && !section && <p className="text-white">لم نجد أقسام قراءة في هذه الوحدة. {full ? " افتح الوحدة كاملة لمراجعة موادها." : ""}</p>}
    {section && <>
      {data?.bookmark && <div className="text-amber-100"><StudySave key={data.bookmark.scope} initial={{...data.bookmark,value:data.bookmark.value||"0"}}
        value={String(page)} target={{url:"/api/unit?id="+encodeURIComponent(id)}} label="موضع القراءة"/></div>}
      {!source&&<StudyPulse kind="unit" id={id}/>}
      <div className="flex flex-wrap gap-2">
        <input type="search" aria-label="بحث في الكتاب" className="min-h-11 min-w-0 flex-1 rounded-lg bg-white px-2 text-base text-slate-900" placeholder="بحث في الكتاب" value={query} onChange={e=>search(e.target.value)}/>
        <button className={control} disabled={zoom>=30} onClick={()=>resize(zoom+2)}>تكبير</button>
        <button className={control} disabled={zoom<=16} onClick={()=>resize(zoom-2)}>تصغير</button>
      </div>
      {query.trim() && <div className="max-h-32 overflow-auto rounded-lg bg-amber-50 p-2 text-slate-900" aria-live="polite">
        {pages.some(p=>(p.heading+" "+p.body).includes(query.trim())) ? pages.map((p,i)=>
          (p.heading+" "+p.body).includes(query.trim()) && <button key={i} className="block min-h-11 w-full text-right underline" onClick={()=>{flip(i-page);search("")}}>{i+1} · {p.heading}</button>) : "لا توجد نتيجة في هذه الوحدة."}
      </div>}
      <article style={{fontSize:zoom,lineHeight:1.9,overflowWrap:"anywhere"}} ref={leaf} key={page} dir="rtl" aria-live="polite"
        className="max-h-[43dvh] min-h-48 origin-right touch-pan-y overflow-y-auto overscroll-contain whitespace-pre-wrap rounded-l-2xl rounded-r-md border-r-8 border-[#cdaf80] bg-gradient-to-l from-[#e3cfa8] via-[#fff9e9] via-10% to-[#fffdf5] p-5 text-lg leading-9 text-slate-900 shadow-[0_4px_0_#cfb995,0_7px_0_#fff4d5] sm:p-8"
        onTouchStart={e=>{const t=e.touches[0];start.current=e.touches.length===1?{x:t.clientX,y:t.clientY}:null}}
        onTouchEnd={e=>{
          const from=start.current;start.current=null;
          if(!from||e.touches.length)return;
          const t=e.changedTouches[0],dx=t.clientX-from.x;
          if(Math.abs(dx)>60&&Math.abs(dx)>2*Math.abs(t.clientY-from.y))flip(dx>0?1:-1);
        }}>
        <h3 className="mb-3 border-b border-amber-800/30 pb-2 font-black text-teal-950">{section.heading}</h3>
        {section.body}
      </article>
      <nav className="flex flex-wrap items-center justify-between gap-2 pt-3 text-white" aria-label="صفحات الوحدة">
        <button className={control} disabled={!page} onClick={()=>flip(-1)}>السابق</button>
        <span>{page+1} من {pages.length}</span>
        {page+1<pages.length?<button className={control} onClick={()=>flip(1)}>التالي</button>:
          <button className={control} disabled={saving||saved} onClick={complete}>{saved?"تم تسجيل الإكمال":saving?"جارٍ الحفظ…":"تسجيل إكمال الوحدة"}</button>}
      </nav>
    </>}
  </div>
  </>
}
