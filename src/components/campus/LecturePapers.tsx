"use client";

import {useEffect,useState} from "react";
import {StudyTasks} from "./StudyTasks";
import {LecturePdfView} from "./LecturePdfView";

type Paper = {id:string;title:string};
const button="min-h-11 rounded-lg bg-teal-800 px-3 text-sm font-bold text-white";

export function LecturePapers({programId}:{programId:string}) {
  const [data,setData]=useState<{papers:Paper[];more:boolean}>();
  const [retry,reload]=useState(0);
  const [error,fail]=useState(false);
  const [paper,select]=useState<Paper|null>(null);
  const [page,step]=useState(1);
  useEffect(()=>{
    const ctl=new AbortController();
    fetch("/api/campus/lectures/papers?programId="+encodeURIComponent(programId)+"&page="+page,{cache:"no-store",signal:ctl.signal})
      .then(async response=>{
        const body=await response.json();
        if(!response.ok || !Array.isArray(body.papers))throw Error("papers");
        if(!ctl.signal.aborted)setData(body);
      }).catch(()=>{if(!ctl.signal.aborted)fail(true)});
    return ()=>ctl.abort();
  },[programId,page,retry]);

  function change(next:number) {
    setData(undefined);fail(false);select(null);step(next);
  }

  return <div className="space-y-3">
    <section aria-label="ملفات المحاضرات الورقية" className="space-y-3 rounded-xl border bg-white p-3">
      <h3 className="font-bold">ملفات المحاضرات الورقية (PDF)</h3>
      <p className="text-sm">نفس ملفات الكتب المرفوعة والمتاحة لبرنامجك، بدون نسخة ثانية أو تسجيل حضور.</p>
      {error?<p role="alert">تعذّر التحقق من إتاحة الملفات. <button className={button} type="button" onClick={()=>{fail(false);reload(n=>n+1)}}>أعد المحاولة</button></p>:
        !data?<p role="status">جارٍ تحميل الملفات المسموح بها…</p>:
        !data.papers.length?<p>لا يظهر ملف PDF متاح لحسابك في هذه الصفحة.</p>:
        <ul className="space-y-2">{data.papers.map(item=><li key={item.id}>
          <button type="button" aria-expanded={paper?.id===item.id} className={button}
            onClick={()=>select(paper?.id===item.id?null:item)}>{paper?.id===item.id?"أغلق":"افتح"} · {item.title}</button>
        </li>)}</ul>}
      {paper&&<LecturePdfView key={paper.id} {...paper}/>}
      <nav aria-label="صفحات ملفات المحاضرات" className="flex gap-2">
        {page>1&&<button type="button" className={button} onClick={()=>change(page-1)}>الملفات السابقة</button>}
        {data?.more&&<button type="button" className={button} onClick={()=>change(page+1)}>المزيد من الملفات</button>}
      </nav>
    </section>
    <StudyTasks key={programId} programId={programId} lectureReadingOnly/>
  </div>;
}
