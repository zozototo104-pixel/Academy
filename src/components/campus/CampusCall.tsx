"use client";

import { useEffect, useRef, useState } from "react";
import { campusLocalDictation } from "./campus-speech";

interface Dictation {
  lang: string;
  processLocally?: boolean;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  abort(): void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
}

type Recognizer = {
  new(): Dictation;
  available?(options: { langs: string[]; processLocally: true }): Promise<string>;
};

export default function CampusCall({ask,disabled,pitch=1}:{pitch?:number;ask:(text:string)=>Promise<string|undefined>;disabled:boolean}) {
  const stopRef=useRef<null|(()=>void)>(null);
  const currentAsk=useRef(ask);
  const [live,setLive]=useState(false);
  const [consent,agree]=useState(false);
  const [message,info]=useState("");
  useEffect(()=>{currentAsk.current=ask;},[ask]);
  useEffect(()=>{
    const stop=()=>stopRef.current?.();
    const hidden=()=>{if(document.hidden) stop();};
    document.addEventListener("visibilitychange",hidden);
    window.addEventListener("pagehide",stop);
    return ()=>{document.removeEventListener("visibilitychange",hidden);window.removeEventListener("pagehide",stop);stop();};
  },[]);

  async function begin() {
    if(disabled || !consent || stopRef.current) return;
    const browser=window as Window & {SpeechRecognition?:Recognizer;webkitSpeechRecognition?:Recognizer};
    const Speech=browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    const synth=window.speechSynthesis;
    if(!Speech || !synth || !window.SpeechSynthesisUtterance) {
      info("المحادثة الصوتية غير مدعومة في هذا المتصفح. يمكنك الكتابة.");return;
    }
    let mic:Dictation|undefined;
    let stopped=false, timer=0;
    const controller=new AbortController();
    const stop=(reason="انتهت المحادثة الصوتية.")=>{
      if(stopped) return;
      stopped=true;stopRef.current=null;
      controller.abort();window.clearTimeout(timer);
      try {mic?.abort();} catch { /* Recognition may already have ended before cleanup. */ }
      synth.cancel();setLive(false);info(reason);
    };
    stopRef.current=stop;setLive(true);
    async function check(){
      const r=await fetch("/api/campus/access?plan=voice",{cache:"no-store",signal:controller.signal});
      if(!r.ok || !(await r.json()).active) throw Error();
    }
    async function listen(){
      if(stopped || !Speech) return;
      try {
        info("جارٍ التحقق من التفعيل…");
        await check();
        const local=await campusLocalDictation(Speech);
        if(stopped) return;
        const rec=local ?? new Speech();
        mic=rec;rec.lang="ar-SA";rec.continuous=false;rec.interimResults=false;
        let answered=false;
        rec.onresult=async e=>{
          if(stopped || answered) return;
          answered=true;
          const text=e.results[0]?.[0]?.transcript.trim();
          if(!text || text.length>500) return stop("لم ألتقط سؤالًا واضحًا. جرّب سؤالًا أقصر.");
          info("الموظف يراجع سؤالك…");
          try {
            await check();
            if(stopped) return;
            const answer=await currentAsk.current(text);
            if(stopped) return;
            if(!answer) return stop("تعذّر استلام الرد. راجع الرسالة المكتوبة.");
            await check();
            if(stopped) return;
            const line=new SpeechSynthesisUtterance(answer);
            const voice=synth.getVoices().find(v=>v.localService && v.lang.startsWith("ar"));
            if(voice) line.voice=voice;
            line.pitch=pitch;
            line.lang=voice?.lang || "ar-SA";
            line.onend=()=>{if(!stopped)timer=window.setTimeout(()=>void listen(),350);};
            line.onerror=()=>stop("تعذّرت القراءة الصوتية. الرد متاح كتابةً.");
            info("الموظف يجيب… سيعود الميكروفون للعمل بعد الرد.");synth.speak(line);
          } catch {stop("تعذّر التحقق من صلاحية الصوت. حدّث الاشتراك.");}
        };
        rec.onend=()=>{if(!answered) stop("انتهى الاستماع. ابدأ مجددًا عندما تكون جاهزًا.");};
        rec.onerror=event=>{if(!answered)stop(event.error==="not-allowed"?"اسمح بالميكروفون أولًا.":"تعذّر التقاط الصوت. جرّب مجددًا.");};
        rec.start();info("الميكروفون مفتوح · تكلّم الآن");
      } catch { stop("تعذّر بدء المحادثة. راجع تفعيل الحساب ودعم المتصفح."); }
    }
    await listen();
  }
  return <div className="space-y-2">
    <label className="block"><input type="checkbox" checked={consent} disabled={live} onChange={e=>agree(e.target.checked)}/> أوافق على إرسال كلامي تلقائيًا بعد كل سؤال. قد تعالج خدمة المتصفح الصوت ونص الرد، وقد يعالج مزوّد المنصة السؤال. سأستخدم مكانًا خاصًا ولن أذكر أسرارًا.</label>
    <button type="button" className="rounded-lg bg-white px-3 py-2 font-bold text-slate-900 disabled:opacity-60" disabled={!live && (!consent || disabled)} onClick={()=>live?stopRef.current?.():void begin()}>{live?"إنهاء المكالمة":"بدء المحادثة الصوتية"}</button>
    <p role="status">{message}</p>
  </div>;
}
