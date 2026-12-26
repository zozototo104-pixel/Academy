"use client";

import {useEffect, useRef, useState, type ReactNode} from "react";
import {ExternalMeeting,LectureHelp} from "./CampusJoin";
import {ReadingDesk, StudyBook} from "./StudyBook";
import {LecturePapers} from "./LecturePapers";
import {StudentLectures} from "@/components/aact/StudentLectures";
import {useAppStore,type AppUser} from "@/lib/store";

type View = 'meetings' | 'recordings' | 'papers';

// Keep the official player mounted so opening the book preserves the viewing position.
function RecordingDesk({player,programId,unitId}:{player:ReactNode;programId:string;unitId?:string}) {
  const screen=useRef<HTMLDivElement>(null);
  const [open,show]=useState(false);
  const [turn,flip]=useState(0);
  function read() {
    screen.current?.querySelector("video")?.pause();
    show(true);
  }
  return <div className="space-y-2">
    <div ref={screen} className="rounded-xl border-4 border-slate-800 bg-slate-900 p-1">{player}</div>
    <ReadingDesk reading={open} turn={turn} lecture/>
    {unitId && (open ? <section aria-label="كتاب الوحدة المرتبطة">
      <StudyBook programId={programId} id={unitId} close={()=>show(false)} closeLabel="إغلاق الكتاب والعودة للتسجيل"
        onTurn={delta=>flip(n=>delta*(Math.abs(n)+1))}/>
    </section> : <button type="button" className="min-h-11 rounded-lg bg-teal-800 px-3 text-white"
      onClick={read}>افتح كتاب الوحدة المرتبطة</button>)}
  </div>;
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
      {([["meetings","لقاءاتي مع المشرف"],["recordings","المحاضرات المنشورة"],["papers","المحاضرات الورقية وملفات PDF"]] as const).map(([value,label])=>
        <button key={value} type="button" aria-pressed={view===value} onClick={()=>choose(value)}
          className="min-h-11 rounded-lg border px-3 font-bold aria-pressed:bg-teal-800 aria-pressed:text-white">{label}</button>)}
    </nav>
    {view==="papers" ? <LecturePapers key={programId} programId={programId}/> : <StudentLectures key={programId+":"+view} programId={programId} campus={{
      view, help:<LectureHelp/>,
      renderExternalMeeting:join=><ExternalMeeting>{join}</ExternalMeeting>,
      renderRecording:(player,videoId,unitId)=><RecordingDesk key={videoId} player={player} programId={programId} unitId={unitId}/>,
    }}/>}
  </>;
}
