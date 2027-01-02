"use client";

import {useEffect,useRef,useState} from "react";
import Image from "next/image";
import type {DIRECTOR_OFFICE_VIEWS} from "./director-office-scene";
import {DIRECTOR_FALLBACK} from "./director-office-fallback";
import {DirectorDisplaySelector} from "./DirectorDisplaySelector";

type View=keyof typeof DIRECTOR_OFFICE_VIEWS;

// Visual QA only. Entering the scene cannot create a booking or open audio/video.
export function DirectorRoomPreview({showDisplayOptions=true}:{showDisplayOptions?:boolean}={}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const move=useRef<(view:View,instant?:boolean)=>void>(()=>{});
  const [view,select]=useState<View>("entrance");
  const [status,report]=useState<"loading"|"ready"|"fallback">("loading");
  const [figure,setFigure]=useState<"loading"|"ready"|"unavailable">("loading");

  useEffect(()=>{
    const element=canvas.current;
    if(!element)return;
    let active=true;
    let frame=0;
    let lost=false;
    let close=()=>{};
    let closeFigure=()=>{};
    const abortFigure=new AbortController();
    const stop=()=>{
      if(!active)return;
      lost=true;
      abortFigure.abort();
      cancelAnimationFrame(frame);
      move.current=()=>{};
      report("fallback");
    };
    element.addEventListener("webglcontextlost",stop);
    void Promise.all([import("three"),import("./director-office-scene"),import("./director-office-display")]).then(([T,office,display])=>{
      if(!active)return;
      const renderer=new T.WebGLRenderer({canvas:element,antialias:true});
      close=()=>renderer.dispose();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));
      renderer.outputColorSpace=T.SRGBColorSpace;
      renderer.toneMapping=T.ACESFilmicToneMapping;
      renderer.toneMappingExposure=1.05;
      const {scene,dispose}=office.createDirectorOfficeScene(display.drawDirectorPlaque);
      close=()=>{dispose();renderer.dispose()};
      const camera=new T.PerspectiveCamera(57,16/9,.065,25);
      const target=new T.Vector3();
      const render=()=>renderer.render(scene,camera);
      const resize=()=>{
        if(!active || lost || !element.clientWidth || !element.clientHeight)return;
        const {clientWidth:w,clientHeight:h}=element;
        renderer.setSize(w,h,false);
        camera.aspect=w/h;
        camera.fov=w<h*1.3?67:57;
        camera.updateProjectionMatrix();
        render();
      };
      move.current=(next,instant)=>{
        cancelAnimationFrame(frame);
        const positions=office.DIRECTOR_OFFICE_VIEWS[next];
        const at=new T.Vector3(...positions.eye);
        const to=new T.Vector3(...positions.target);
        if(instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches){
          camera.position.copy(at);target.copy(to);camera.lookAt(target);render();return;
        }
        const path=office.directorCameraPath([camera.position.x,camera.position.y,camera.position.z],positions.eye);
        const oldTarget=target.clone(), start=performance.now();
        const animate=(now:number)=>{
          if(!active || lost)return;
          const elapsed=Math.min(1,(now-start)/path.duration);
          const ease=elapsed*elapsed*(3-2*elapsed);
          camera.position.set(...path.at(elapsed));
          target.lerpVectors(oldTarget,to,ease);
          camera.lookAt(target);
          render();
          if(elapsed<1)frame=requestAnimationFrame(animate);
        };
        frame=requestAnimationFrame(animate);
      };
      const observer=new ResizeObserver(resize);
      observer.observe(element);
      close=()=>{observer.disconnect();dispose();renderer.dispose()};
      move.current("entrance",true);
      resize();
      report("ready");
      void display.loadDirectorFigure(abortFigure.signal).then(model=>{
        if(!active||lost){model.dispose();return;}
        closeFigure=model.dispose;
        scene.add(model.root);
        render();
        setFigure("ready");
      }).catch(()=>{
        if(active&&!lost)setFigure("unavailable");
      });
    }).catch(()=>{
      close();close=()=>{};
      stop();
    });
    return ()=>{
      active=false;
      abortFigure.abort();
      cancelAnimationFrame(frame);
      move.current=()=>{};
      element.removeEventListener("webglcontextlost",stop);
      closeFigure();
      close();
    };
  },[]);

  function go(next:View,instant=false){select(next);move.current(next,instant)}

  const button="min-h-11 rounded-lg border border-teal-800 px-4 py-2 text-sm font-bold text-teal-950 hover:bg-teal-50 disabled:opacity-50";
  const fallback=DIRECTOR_FALLBACK[view];
  return <section className="space-y-3">
    <div className="relative overflow-hidden rounded-2xl bg-[#172633]">
      <canvas ref={canvas} hidden={status==="fallback"} aria-label="المشهد ثلاثي الأبعاد لمكتب الدكتور محمد"
        className={status==="fallback"?"hidden":"block aspect-[4/3] w-full sm:aspect-auto sm:h-[min(58dvh,520px)]"}/>
      {status==="loading"&&<p role="status" className="absolute bottom-3 right-3 rounded-lg bg-black/75 p-2 text-white">جارٍ تجهيز المكتب…</p>}
      {status==="fallback"&&<figure className="m-0 text-white">
        <Image key={fallback.src} unoptimized loading="eager" src={fallback.src} width={720} height={600}
          alt={fallback.alt} className="block max-h-[min(58dvh,520px)] w-full bg-[#172633] object-contain"/>
        <figcaption className="px-4 py-2 text-sm" role="status">
          {fallback.label} · لقطة من المشهد. العرض الثلاثي المباشر غير مدعوم في هذا المتصفح.
        </figcaption>
      </figure>}
    </div>
    <nav aria-label="معاينة الحركة في المكتب" className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={()=>go("entrance",true)} disabled={status==="loading"||view==="entrance"}>المدخل</button>
      <button type="button" className={button} onClick={()=>go("approach")} disabled={status==="loading"||view==="approach"}>ادخل المكتب</button>
      <button type="button" className={button} onClick={()=>go("seat")} disabled={status==="loading"||view!=="approach"}>اجلس أمام المكتب</button>
      <button type="button" className={button} onClick={()=>go("seat",true)} disabled={status==="loading"||view==="seat"}>تخطّي المشي</button>
    </nav>
    <p role="status" className="text-sm text-slate-700">
      {view==="entrance"?"أنت عند مدخل مكتب الدكتور محمد.":view==="approach"?"دخلت المكتب، ومقعد الزائر أمامك.":"جلست في مقعد الزائر أمام المكتب."}
    </p>
    {status==="ready"&&figure==="unavailable"&&<p role="status" className="text-sm text-slate-700">لم تحمل الشخصية التجريبية. ما زال بإمكانك معاينة المكتب.</p>}
    <p className="text-sm text-slate-700">الشخصية الرجالية في المشهد تمثيلية، وليست صورة أو نسخة رقمية للدكتور محمد.</p>
    {showDisplayOptions&&<DirectorDisplaySelector preview={true}/>}
  </section>;
}
