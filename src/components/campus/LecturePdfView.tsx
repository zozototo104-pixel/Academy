"use client";

import {useEffect,useState} from "react";
import ProgramPdf from "./ProgramPdf";
import {probeLecturePdf} from "../../lib/campus-lecture-pdf";

function NativeViewer({id,title}:{id:string;title:string}) {
  const [state,setState]=useState<"loading"|"ready"|"large"|"failed">("loading");
  const href="/api/books/"+encodeURIComponent(id)+"/download";
  useEffect(()=>{
    const controller=new AbortController();
    void probeLecturePdf(href,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      setState(result==="large"?"large":result?"ready":"failed");
    }).catch(()=>{if(!controller.signal.aborted)setState("failed")});
    return ()=>controller.abort();
  },[href]);
  return <section aria-label="ملف المحاضرة الأصلي PDF" className="space-y-2 rounded-xl bg-white p-3 text-slate-900">
    <h4 className="font-bold">{title}</h4>
    {state==="loading" && <p role="status">جارٍ فتح الملف الأصلي…</p>}
    {state==="failed" && <p role="alert">تعذّر فتح هذا الملف أو انتهت إتاحته لحسابك.</p>}
    {state==="large" && <p>الملف كبير للمعاينة داخل القاعة. افتحه من عارض المنصة.</p>}
    {state==="ready" && <iframe src={href} title={title+" (PDF)"} className="h-[55dvh] min-h-64 w-full rounded-lg border"/>}
    {(state==="ready" || state==="large") && <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">افتح في عارض المنصة</a>}
  </section>;
}


export function LecturePdfView({id,title}:{id:string;title:string}) {
  const [native,choose]=useState(false)
  return <div className="min-w-0 space-y-2">
    {native?<NativeViewer id={id} title={title}/>:<ProgramPdf key={id} id={id} title={title}/>}
    <button type="button" className="min-h-11 underline" onClick={()=>choose(!native)}>
      {native?"العودة للقارئ وحفظ الصفحة":"فتح عارض الجهاز داخل القاعة دون حفظ الصفحة"}
    </button>
  </div>
}
