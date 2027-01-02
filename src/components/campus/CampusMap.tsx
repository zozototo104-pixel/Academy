"use client";

import {LiveCounts} from './Office'
import type {Snapshot} from '../../lib/campus-office'
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { campusRoute, stops, floorOf, liftStop, stairLanding, WALL_COLLIDERS, upperWalls, hallWalls, type Stop, type Vec2 } from "./campus-data";
import {floorPlans,mapX as x,mapY as y,placeMapPins} from "./campus-map-layout";
import type { CampusSceneApi } from "./campus-scene";
import { campusDestination } from "../../lib/campus-intents";
import { deskFor, suggest } from "./campus-services";

export const levels=["الأرضي","الأول","الثاني · الأنشطة"];
type Point=ReturnType<CampusSceneApi["location"]>;
export function findStops(query:string) {
  const normalize=(s:string)=>s.replace(/[إأآ]/g,"ا").replace(/[ً-ْـ]/g,"").replace(/ة/g,"ه").replace(/ى/g,"ي").toLowerCase();
  const words=normalize(query).split(/\s+/).filter(Boolean);
  const service=suggest(query)[0];
  const phrase=normalize(query.trim());
  const directorMatch=/(?:دكتور\s*محمد|الدكتور\s*محمد|مدير\s*الاكاديمي[هة]|مكتب\s*(?:ال)?مدير)/.test(phrase);
  const named=directorMatch?stops.find(s=>s.id==="director-office"):stops.find(s=>phrase.includes(normalize(s.role)));
  const first=campusDestination(query) || named?.id || (service && deskFor(service.id)?.id);
  return stops.filter(s=>{
    const text=normalize([s.role,s.specialty,...("topics" in s?s.topics.map(t=>t.question):[])].join(" "));
    return s.id===first || words.some(w=>w.length>1&&text.includes(w.replace(/^ال(?=.)/,"")));
  }).sort((a,b)=>Number(b.id===first)-Number(a.id===first));
}
// Re-evaluate the intended destination when account permissions arrive.
// A hidden first match must never silently redirect to a different desk.
export function mapSelection(results:Stop[], chosen:Stop|undefined, hidden:string[]) {
  const target=chosen ?? results[0];
  return target && !hidden.includes(target.id) ? target : undefined;
}
function pathFor(point:Point,stop?:Stop){
  return stop ? campusRoute(point,point.floor>0,stop.id,point.floor===2):[];
}
function distance(path:Vec2[]) {
  return Math.round(path.slice(1).reduce((v,p,i)=>v+Math.hypot(p.x-path[i].x,p.z-path[i].z),0));
}
// yaw=0 faces -Z. Wrap the difference so turns still work after a full spin.
export function nextDirection(point:Point,path:Vec2[]) {
  const next=path.slice(1).find(p=>Math.hypot(p.x-point.x,p.z-point.z)>.12);
  if (!next) return "";
  const angle=Math.atan2(next.x-point.x,point.z-next.z)-point.yaw;
  const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
  if (Math.abs(turn)>Math.PI*.82) return "استدر للخلف";
  if (Math.abs(turn)<Math.PI/8) return "تابع للأمام";
  return turn>0 ? "اتجه يمينًا" : "اتجه يسارًا";
}
function Plan({hidden=[],floor,point,selected,select,small=false}:{hidden?:string[];floor:number;point?:Point;selected?:Stop;select?:(s:Stop)=>void;small?:boolean}) {
  const plan=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(280);
  useLayoutEffect(()=>{
    const el=plan.current;
    if(!el || small)return;
    const measure=()=>setWidth(el.getBoundingClientRect().width || 280);
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[small]);
  const walls=[WALL_COLLIDERS,upperWalls,hallWalls][floor];
  const pins=stops.filter(s=>!hidden.includes(s.id)&&floorOf(s.id)===floor);
  const labels=small?[]:placeMapPins(pins,floor,width);
  const labelSize=small?20:Math.max(20,12*floorPlans[floor][2]/width);
  const path=point ? pathFor(point,selected):[];
  const lift=liftStop(floor);
  const stair=stairLanding(floor===1);
  return <div ref={plan} className={"relative overflow-hidden rounded-xl bg-[#112b43]"+(small?"":" min-w-[280px]")} dir="ltr">
    <svg className="block w-full" viewBox={floorPlans[floor].join(" ")} role="img" aria-label={"مخطط الطابق "+levels[floor]}>
      <rect x={floor?100:20} y={[20,140,100][floor]} width={floor?640:800} height={[520,260,360][floor]} rx="9" fill="#203f58" stroke="#7792a3" strokeWidth="3"/>
      {floor===1 && <g>
        <rect x="498" y="400" width="116" height="92" rx="5" fill="#2a394b" stroke="#e8cd96" strokeWidth="2.5"/>
        {!small && <text x="478" y="458" textAnchor="end" fill="#f7e7bf" fontSize={labelSize} fontWeight="700">مكتب الدكتور محمد</text>}
      </g>}
      {floor===2 && <rect x="32" y="240" width="68" height="80" fill="#226d78"/>}
      {floor===2 && <rect x="740" y="240" width="60" height="80" fill="#246752"/>}
      {walls.map(w=><rect key={w.id} x={x(w)-w.w*10} y={y(w)-w.d*10} width={Math.max(6,w.w*20)} height={Math.max(6,w.d*20)} fill="#9fb5bf"/>)}
      {floor!==2 && <g transform={`translate(${x(stair)} ${y(stair)-12})`}>
        <rect x={-1.5*labelSize} y={-labelSize} width={3*labelSize} height={1.6*labelSize} fill="#405c76" rx="7"/>
        <text fill="white" fontSize={labelSize} textAnchor="middle" y={labelSize*.12}>درج</text>
      </g>}
      <text x={x(lift)} y={y(lift)+(floor===0?48:-16)} textAnchor="middle" fill="#e1f3fc" fontSize={labelSize}>مصعد</text>
      {path.length>1 && <polyline points={path.map(p=>x(p)+","+y(p)).join(" ")} fill="none" stroke="#ffd284" strokeWidth={small?10:6} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="12 9"/>}
      {labels.map(p=><line key={p.stop.id} x1={x(p.stop.position)} y1={y(p.stop.position)} x2={p.x} y2={p.y} stroke={p.stop.id===selected?.id?"#ffd284":"#72e6d5"} strokeWidth="2" vectorEffect="non-scaling-stroke"/>)}
      {pins.map(s=><circle key={s.id} cx={x(s.position)} cy={y(s.position)} r={small?16:7} fill={s.id===selected?.id?"#ffd284":"#42baa8"}/>)}
      {point && <g transform={`translate(${x(point)} ${y(point)}) rotate(${point.yaw*180/Math.PI})`}>
        <circle r={small?23:16} fill="#3485e1" stroke="white" strokeWidth="4"/><path d="M0 -30L-11 -6L0 -11L11 -6Z" fill="white"/>
      </g>}
    </svg>
    {labels.map(({stop:s,left,top})=><button key={s.id} type="button"
      aria-label={"حدّد على الخريطة · "+s.role} aria-pressed={s.id===selected?.id} title={s.role}
      onClick={()=>select?.(s)} style={{left:left+"%",top:top+"%"}}
      className="group absolute grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white">
      <span className={"grid size-8 place-items-center rounded-full border-2 text-sm font-black text-slate-950 shadow-md "+
        (s.id===selected?.id?"border-white bg-amber-300":"border-[#112b43] bg-teal-200 group-hover:bg-white")}>{stops.indexOf(s)+1}</span>
    </button>)}
  </div>;
}
const chip="min-h-11 rounded-xl px-3 py-2 text-sm font-bold";
type SceneRef={current:CampusSceneApi|null};
export function CampusMap({hidden=[],counts,api,close,choose,onAutoWalk,current,canWalk}:{hidden?:string[];counts?:Snapshot['counts'];api:SceneRef;close:()=>void;choose:(s:Stop,walk:boolean,explore?:boolean)=>void;onAutoWalk?:(s:Stop)=>void;current?:Stop|null;canWalk:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [point,setPoint]=useState<Point>();
  const [manualFloor,show]=useState(0);
  const [query,search]=useState("");
  const [chosen,select]=useState<Stop|undefined>(current??undefined);
  useEffect(()=>{
    const el=dialog.current;
    const locate=()=>{const p=api.current?.location(); if(p){setPoint(p);show(p.floor);}};
    locate();
    el?.showModal();
    return ()=>el?.close();
  },[api]);
  const results=query.trim()?findStops(query):[];
  const selected=mapSelection(results,chosen,hidden);
  const floor=selected && query.trim()?floorOf(selected.id):manualFloor;
  const matches=(query.trim()?results:stops.filter(s=>floorOf(s.id)===floor)).filter(s=>!hidden.includes(s.id));
  const detail=useRef<HTMLElement>(null);
  const floors=useRef<HTMLDivElement>(null);
  const [selection,setSelection]=useState(0);
  const pick=(s:Stop)=>{select(s);show(floorOf(s.id));setSelection(n=>n+1);};
  useLayoutEffect(()=>{
    if(!selection || !detail.current)return;
    detail.current.focus({preventScroll:true});
    detail.current.scrollIntoView({block:"center",behavior:"instant"});
  },[selection]);
  const changeFloor=(i:number)=>{
    search("");show(i);select(undefined);
  };
  const changing=point && selected && floorOf(selected.id)!==point.floor;
  return <dialog id="campus-map" ref={dialog} aria-label="خريطة المقر" onCancel={e=>{e.preventDefault();close();}}
    className="m-auto max-h-[94dvh] w-[min(96vw,960px)] max-w-[96vw] overflow-y-auto overscroll-contain rounded-3xl bg-[#0d2036] text-white shadow-2xl backdrop:bg-slate-950/75 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-amber-200" dir="rtl">
    <header className="sticky top-0 z-10 flex items-center justify-between border-b border-white/10 bg-[#0d2036] px-3 py-2 sm:px-5">
      <div><h2 className="font-black text-amber-200">خريطة المقر</h2><p className="text-xs">{point?"● أنت هنا · الطابق "+levels[point.floor]:"دليل المكاتب والقاعات"}</p></div>
      <button type="button" className={chip+" bg-white/10"} onClick={close}>إغلاق ×</button>
    </header>
    <div className="p-3 sm:p-4">
      <input type="search" aria-label="بحث عن خدمة أو مكتب" placeholder="ابحث عن مكتب أو قاعة…" className="w-full rounded-xl bg-white p-3 text-right text-slate-950 placeholder:text-slate-600"
        value={query} onChange={e=>{search(e.target.value);select(undefined);}}
        onKeyDown={e=>{
          if(e.key==="Enter" && !e.nativeEvent.isComposing && query.trim() && selected){
            e.preventDefault(); pick(selected);
          }
        }}/>
      <details className="text-sm">
        <summary className="cursor-pointer py-3 font-bold text-teal-200">وصول مباشر إلى الخدمات</summary>
        <nav className="mb-3 flex flex-wrap gap-1" aria-label="وصول مباشر إلى الخدمات">
          {[
            ["director-office","مكتب الدكتور محمد"],
            ["research","البحوث والشهادات"],["finance-scholarships","الدفع والمنح"],["faculty-exams","الامتحانات والالتماسات"],
            ["advisor","مكتب مشرف البرنامج"],["lecturer","مكتب المحاضِرة"],["library","المكتبة العامة"]
          ].map(([id,title])=>{
            const target=stops.find(s=>s.id===id);
            if(!target || hidden.includes(id)) return null;
            const isDirector=id==="director-office";
            return <button key={id} type="button"
              className={chip+(isDirector?" bg-amber-300 text-slate-950 hover:bg-amber-200":" bg-teal-800 hover:bg-teal-700")}
              onClick={()=>isDirector && canWalk && onAutoWalk ? onAutoWalk(target) : choose(target,false)}>{title}</button>;
          })}
        </nav>
        {counts&&<><p className="text-xs">المتصلون الآن · أعداد تقريبية دون أسماء</p><LiveCounts counts={counts}/></>}
      </details>
      <div ref={floors} role="group" aria-label="اختر الطابق" className="mb-3 grid grid-cols-[1fr_1fr_1.6fr] gap-1">
        {levels.map((label,i)=><button type="button" key={i}
          className={"min-h-11 rounded-xl px-1 text-xs font-bold sm:text-sm "+(floor===i?"bg-amber-200 text-slate-950":"bg-white/10 hover:bg-white/20")}
          aria-pressed={floor===i} onClick={()=>changeFloor(i)}
          onKeyDown={e=>{
            if(e.altKey||e.metaKey||e.ctrlKey||e.nativeEvent.isComposing)return;
            const n=levels.length;
            const next=e.key==="ArrowLeft"?(i+1)%n:e.key==="ArrowRight"?(i+n-1)%n:
              e.key==="Home"?0:e.key==="End"?n-1:undefined;
            if(next===undefined)return;
            e.preventDefault();
            changeFloor(next);
            floors.current?.querySelectorAll("button")[next]?.focus();
          }}>{label}</button>)}
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[1.45fr_1fr]">
        <div>
          <div className="overflow-x-auto">
            <Plan hidden={hidden} floor={floor} point={point?.floor===floor?point:undefined} selected={selected} select={pick}/>
          </div>
          <div className="py-2 text-xs leading-5 text-sky-100">
            {point?.floor===floor && <span className="text-sky-200">● موقعك بالأزرق · </span>}
            اختر رقمًا أو اسمًا لعرض الخدمة
          </div>
          {query.trim() && !selected && matches.length>0 && <p role="status">اختر وجهة من النتائج المتاحة لحسابك.</p>}
          {selected && <section ref={detail} tabIndex={-1} aria-label={selected.role}
            className="scroll-mt-16 rounded-2xl border border-amber-200/50 bg-white/5 p-3 text-sm focus-visible:outline-2 focus-visible:outline-amber-200">
            <b>{selected.role} · {levels[floorOf(selected.id)]}</b>
            <p className="my-1 text-sky-100">{selected.specialty}</p>
            {selected.id==="director-office" && <p className="mb-2 text-xs text-amber-100">اللافتة والخريطة لا تمنحان صلاحية مقابلة؛ التحقق من الأهلية والموعد يتم من الخادم عبر الخدمة الرسمية.</p>}
            {changing && <p className="mb-2 text-amber-200">المكتب في طابق آخر. اتبع المسار إلى {selected.id==="director-office" || floorOf(selected.id)===2 || point.floor===2?"المصعد":"الدرج"}{selected.id==="director-office"?"":" أو انتقل مباشرة"}.</p>}
            <div className="flex flex-wrap gap-2">
              {selected.id==="director-office" ? (
                canWalk ? <>
                  {onAutoWalk && <button type="button" className={chip+" bg-amber-300 text-slate-950"} onClick={()=>onAutoWalk(selected)}>وصول تلقائي عبر الممر والمصعد</button>}
                  <button type="button" className={chip+" bg-white/10"} onClick={()=>choose(selected,true)}>دلّني مشيًا</button>
                </> : <button type="button" className={chip+" bg-teal-700"} onClick={()=>choose(selected,false)}>افتح خدمة مكتب الدكتور محمد</button>
              ) : <>
                <button className={chip+" bg-teal-700"} onClick={()=>choose(selected,false)}>انتقل الآن</button>
                {canWalk && floorOf(selected.id)===2 && <button type="button" className={chip+" bg-amber-200 text-slate-950"} onClick={()=>choose(selected,false,true)}>تجوّل داخل القاعة</button>}
                {canWalk && <button className={chip+" bg-white/10"} onClick={()=>choose(selected,true)}>دلّني مشيًا</button>}
              </>}
            </div>
          </section>}
        </div>
        <div className="space-y-1 md:max-h-[51dvh] md:overflow-auto">
          <p role="status" className="mb-2 text-sm font-bold text-teal-200">
            {matches.length ? (query.trim()?"نتائج البحث":"وجهات الطابق "+levels[floor])+" ("+matches.length+")"
              : query.trim()?"لم أجد هذه الخدمة. جرّب كلمة أخرى أو اسأل الاستقبال.":"لا تظهر وجهات متاحة في هذا الطابق حاليًا."}
          </p>
          {matches.map(s=><button type="button" key={s.id} aria-pressed={s.id===selected?.id} onClick={()=>pick(s)} className={"flex w-full items-center gap-2 rounded-xl p-2 text-right text-xs "+(selected===s?"bg-teal-800":"bg-white/5 hover:bg-white/10")}>
            <b className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-teal-200 text-slate-950">{stops.indexOf(s)+1}</b>
            <span><b className="block text-sm">{s.role}</b>{levels[floorOf(s.id)]} · {s.specialty}</span>
          </button>)}
        </div>
      </div>
      <button type="button" className={chip+" mt-3 border border-amber-200/50"} onClick={()=>choose(stops[0],false)}>العودة إلى الاستقبال</button>
    </div>
  </dialog>;
}

export function Navigator({api,stop,open,arrived,goFloor,cancel}:{api:SceneRef;stop:Stop;open:()=>void;arrived:boolean;goFloor:()=>void;cancel:()=>void}) {
  const [point,locate]=useState<Point>();
  useEffect(()=>{
    const timer=window.setInterval(()=>{const p=api.current?.location();if(p)locate(prev=>prev && prev.floor===p.floor && Math.hypot(prev.x-p.x,prev.z-p.z)<.15 && Math.abs(prev.yaw-p.yaw)<.1?prev:p);},250);
    return ()=>window.clearInterval(timer);
  },[api]);
  if(!point) return null;
  const path=pathFor(point,stop);
  const left=distance(path), change=floorOf(stop.id)!==point.floor;
  const transfer=point.floor===2 || floorOf(stop.id)===2 || stop.id==="director-office" ? "المصعد" : "الدرج";
  const direction=nextDirection(point,path);
  const instruction=arrived ? "وصلت" : !path.length ? "افتح الخريطة للانتقال" :
    change && left===0 ? "وصلت إلى "+transfer : direction || "أنت عند الوجهة";
  return <aside className="absolute left-3 top-[32%] z-30 max-h-[66dvh] w-36 overflow-y-auto rounded-xl bg-[#10233a]/95 p-2 text-xs shadow-xl sm:w-52">
    <button type="button" className="block w-full" onClick={open} aria-label="توسيع الخريطة"><Plan small floor={point.floor} point={point} selected={stop}/></button>
    <p className="my-1 font-bold">{stop.role}</p>
    <p className="font-bold text-amber-200" role="status">{instruction}</p>
    {!arrived && left>0 && <p>{left} م تقريبًا {change?"حتى "+transfer:"حتى الوجهة"}</p>}
    {change && <button type="button" className="mt-1 min-h-11 w-full rounded bg-teal-700 p-2" onClick={goFloor}>المصعد إلى {levels[floorOf(stop.id)]}</button>}
    <button type="button" className="mt-1 min-h-11 w-full py-1 underline" onClick={cancel}>إلغاء المسار</button>
  </aside>;
}
