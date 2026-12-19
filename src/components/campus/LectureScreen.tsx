"use client";

import {useEffect} from "react";
import {StudentLectures} from "@/components/aact/StudentLectures";
import {useAppStore,type AppUser} from "@/lib/store";

// The standalone board has its own client store. Preserve the platform player's watermark.
export function LectureScreen({user,programId}:{user:AppUser;programId:string}) {
  const current=useAppStore(state=>state.user);
  useEffect(()=>{
    useAppStore.setState({user,authChecked:true});
  },[user]);
  if(current?.id!==user.id)return <p role="status">جارٍ تجهيز السبورة…</p>;
  return <StudentLectures programId={programId}/>;
}
