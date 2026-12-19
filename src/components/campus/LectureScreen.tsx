"use client";

import {useEffect, useState} from "react";
import {ReadingDesk, StudyBook} from "./StudyBook";
import {StudentLectures} from "@/components/aact/StudentLectures";
import {useAppStore,type AppUser} from "@/lib/store";

type View = 'meetings' | 'recordings';

function LinkedUnit({programId,unitId}:{programId:string;unitId:string}) {
  const [open,show]=useState(false);
  const [turn,flip]=useState(0);
  return open ? <section aria-label="كتاب الوحدة المرتبطة" className="space-y-2">
    <ReadingDesk reading turn={turn}/>
    <StudyBook programId={programId} id={unitId} close={()=>show(false)} closeLabel="إغلاق الكتاب والعودة للتسجيل"
      onTurn={delta=>flip(n=>delta*(Math.abs(n)+1))}/>
  </section> : <button type="button" className="min-h-11 rounded-lg bg-teal-800 px-3 text-white"
    onClick={()=>show(true)}>افتح كتاب الوحدة المرتبطة</button>;
}

// The standalone board has its own client store. Preserve the platform player's watermark.
export function LectureScreen({user,programId,initialView}:{user:AppUser;programId:string;initialView:View}) {
  const [view,choose]=useState<View>(initialView);
  const current=useAppStore(state=>state.user);
  useEffect(()=>{
    useAppStore.setState({user,authChecked:true});
  },[user]);
  if(current?.id!==user.id)return <p role="status">جارٍ تجهيز السبورة…</p>;
  return <>
    <nav aria-label="نوع المحاضرات" className="mb-3 flex flex-wrap gap-2">
      {([["meetings","لقاءاتي مع المشرف"],["recordings","المحاضرات المنشورة"]] as const).map(([value,label])=>
        <button key={value} type="button" aria-pressed={view===value} onClick={()=>choose(value)}
          className="min-h-11 rounded-lg border px-3 font-bold aria-pressed:bg-teal-800 aria-pressed:text-white">{label}</button>)}
    </nav>
    <StudentLectures key={programId+":"+view} programId={programId} campus={{
      view, renderUnit:unitId=><LinkedUnit key={unitId} programId={programId} unitId={unitId}/>,
    }}/>
  </>;
}
