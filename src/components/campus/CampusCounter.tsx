"use client";
import {useEffect,useRef,useState} from "react";

export function CampusCounter({title}:{title:string}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [failed,fail]=useState(false);
  useEffect(()=>{
    const el=canvas.current;
    if(!el || el.closest("[data-campus-live]"))return;
    let active=true;
    let dispose:(()=>void)|undefined;
    const fallback=()=>{if(active)fail(true)};
    el.addEventListener("webglcontextlost",fallback);
    void import("./counter-scene").then(async ({counterScene})=>{
      if(!active)return;
      const release=await counterScene(el);
      if(active)dispose=release;
      else release();
    }).catch(fallback);
    return ()=>{active=false;el.removeEventListener("webglcontextlost",fallback);dispose?.()};
  },[]);
  return <div className="campus-counter-preview relative shrink-0 border-b-4 border-amber-700 bg-[#122638]">
    {!failed && <canvas ref={canvas} aria-label={title} className="mx-auto block h-[21dvh] max-w-full object-contain"/>}
    <h2 className={failed?"p-2 text-white":"absolute bottom-1 right-2 rounded border border-amber-400/50 bg-slate-950/90 px-3 py-1 text-sm text-amber-100"}>{title}</h2>
  </div>
}
