"use client";

import {useEffect,useState} from "react";
import {readLecturePdf} from "../../lib/campus-lecture-pdf";

export function LecturePdfView({id,title}:{id:string;title:string}) {
  const [url,show]=useState<string>();
  const [state,setState]=useState<"loading"|"ready"|"large"|"failed">("loading");
  const href="/api/books/"+encodeURIComponent(id)+"/download";
  useEffect(()=>{
    const controller=new AbortController();
    let blobUrl="";
    void readLecturePdf(href,controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      if(result==="large"){setState("large");return}
      if(!result){setState("failed");return}
      blobUrl=URL.createObjectURL(result);
      show(blobUrl);
      setState("ready");
    }).catch(()=>{if(!controller.signal.aborted)setState("failed")});
    return ()=>{controller.abort();if(blobUrl)URL.revokeObjectURL(blobUrl)};
  },[href]);
  return <section aria-label="ملف المحاضرة الأصلي PDF" className="space-y-2 rounded-xl bg-white p-3 text-slate-900">
    <h4 className="font-bold">{title}</h4>
    {state==="loading" && <p role="status">جارٍ فتح الملف الأصلي…</p>}
    {state==="failed" && <p role="alert">تعذّر فتح هذا الملف أو انتهت إتاحته لحسابك.</p>}
    {state==="large" && <p>الملف كبير للمعاينة داخل القاعة. افتحه من عارض المنصة.</p>}
    {url && <iframe src={url} title={title+" (PDF)"} className="h-[55dvh] min-h-64 w-full rounded-lg border"/>}
    {(state==="ready" || state==="large") && <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline">افتح في عارض المنصة</a>}
  </section>;
}
