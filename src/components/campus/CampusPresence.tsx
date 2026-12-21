"use client";
import {useEffect,useMemo,useRef,useState,type ReactNode} from "react";
import type {Location,Social} from "../../lib/campus-layout";
import type {Person,seating} from "./campus-seats";
import type {Program} from "./CampusDesk";
import {readLectureSeat,rememberLectureSeat} from "./lecture-return";
import {halls} from "./campus-data";

const path="/api/campus/presence";
const btn="rounded-lg bg-teal-800 px-3 py-2 text-sm text-white disabled:opacity-60";
export function post(url:string,data:object,signal?:AbortSignal){
  return fetch(url,{method:"POST",headers:{"content-type":"application/json"},cache:"no-store",body:JSON.stringify(data),signal,keepalive:!signal});
}
export function useCampusVisit(place:string,offline:boolean){
  useEffect(()=>{
    if(!place||!globalThis.crypto?.randomUUID)return;
    const tab=crypto.randomUUID();
    const ping=()=>{if(!document.hidden)void post(path,{tab,place,action:"visit",signal:offline?"offline":""}).catch(()=>null);};
    const exit=()=>{void post(path,{tab,place,action:"exit"}).catch(()=>null);};
    ping();
    const timer=setInterval(ping,15000);
    window.addEventListener("pagehide",exit);document.addEventListener("visibilitychange",ping);
    return ()=>{clearInterval(timer);window.removeEventListener("pagehide",exit);document.removeEventListener("visibilitychange",ping);exit();};
  },[place,offline]);
}
export function useRoom<T extends {people:Person[];returnKey?:string}>(url:string,place:string,scope:string,revision:number,signal:string,zoom:boolean,social?:Social){
  const position=useRef<Location|undefined>(undefined);
  const [room,show]=useState<T>();
  const [error,report]=useState("");
  const [seat,setSeat]=useState<number>();
  const [pendingSeat,setPending]=useState<number>();
  const [seatNotice,notify]=useState("");
  const sequence=useRef(0);
  const choose=(n:number)=>{setPending(n);notify("جارٍ حجز مقعد "+n+"…");setSeat(n);};
  const [tab]=useState(()=>crypto.randomUUID());
  useEffect(()=>{
    const exit=()=>{void post(url,{tab,action:"leave",place,scope,signal:""}).catch(()=>null);};
    window.addEventListener("pagehide",exit);
    return ()=>{window.removeEventListener("pagehide",exit);exit();};
  },[url,tab,place,scope]);
  useEffect(()=>{
    const controller=new AbortController();
    let timer=0;
    let failedAt=0;
    const lecture=place==="lecture-hall"&&!!scope;
    let previous=lecture?readLectureSeat():undefined;
    async function poll(){
      const mine=++sequence.current;
      try{
        const r=await post(url,{tab,place,scope,action:"pulse",signal,seat,preferred:previous?.seat,returnKey:previous?.key,zoom,social:social?{...social,position:position.current}:undefined},controller.signal);
        const value=await r.json();
        if(controller.signal.aborted||mine!==sequence.current)return;
        if(r.status===409&&seat!==undefined){setSeat(undefined);setPending(undefined);notify("مقعد "+seat+" مشغول. اختر مقعدًا آخر.");report("");return;}
        // This denial does not say whether the stored marker belongs to this room.
        // The authorized lecture list validates or clears it before restoration.
        if(!r.ok){if(r.status===403||r.status===401){show(undefined);if(seat!==undefined){setSeat(undefined);setPending(undefined);notify("تعذّر حجز مقعد "+seat+".");}report(value.error||"لم يعد اللقاء متاحًا.");return;}throw Error();}
        else {
          const seated=(value as T).people?.find(person=>person.mine)?.seat;
          if(lecture&&seated&&value.returnKey){
            if(previous?.key===value.returnKey&&previous?.seat!==seated&&seat===undefined)
              notify("تغيّر مقعدك. أنت الآن في مقعد "+seated+".");
            if(previous?.key!==value.returnKey||previous?.seat!==seated||Date.now()-previous.at>60000){
              rememberLectureSeat(value.returnKey,seated);
              previous=readLectureSeat();
            }
          }
          failedAt=0;show(value);
          if(seat!==undefined){setSeat(undefined);setPending(undefined);notify(seated===seat?"جلست في مقعد "+seat:"ما تأكّد حجز مقعد "+seat+". راجع مقعدك في القائمة.");}
          report("");
        }
      }catch{if(!controller.signal.aborted&&mine===sequence.current){
        if(seat!==undefined){setSeat(undefined);setPending(undefined);notify("تعذّر حجز مقعد "+seat+"، بقيت في مقعدك. حاول مجددًا.");}
        failedAt ||= Date.now();if(social||Date.now()-failedAt>30000)show(undefined);report("انقطع التحديث، نحاول مجددًا.");}}
      if(!controller.signal.aborted&&mine===sequence.current)timer=window.setTimeout(poll,social?2600:5000);
    }
    const reconnect=()=>{window.clearTimeout(timer);void poll();};
    window.addEventListener("online",reconnect);
    void poll();
    return ()=>{window.removeEventListener("online",reconnect);controller.abort();window.clearTimeout(timer);};
  },[url,tab,place,scope,revision,seat,signal,zoom,social]);
  return {room,error,choose,position,pendingSeat,seatNotice,notify};
}
const gestures:Record<string,string>={writing:"يدوّن",hand:"يده مرفوعة",wave:"يلقي التحيّة",help:"يطلب المساعدة",ready:"جاهز",applause:"يصفّق"};
export function Seats({people,choose,manager=false,position,pendingSeat,seatNotice,notify,screen}:{position?:{current:Location|undefined};people:Person[];choose:(n:number)=>void;manager?:boolean;pendingSeat?:number;seatNotice?:string;notify?:(message:string)=>void;screen?:ReactNode}){
  const mine=people.find(p=>p.mine)?.seat;
  const [page,turn]=useState(Math.floor(((mine||1)-1)/24));
  const offset=page*24;
  const canvas=useRef<HTMLCanvasElement>(null);
  const surface=useRef<HTMLDivElement>(null);
  const stage=useRef<ReturnType<typeof seating>|null>(null);
  const [simple,fallback]=useState(()=>typeof WebGL2RenderingContext==="undefined");
  const [walking,walk]=useState(false);
  const [expanded,expand]=useState(false);
  const isExpanded=Boolean(expanded&&screen);
  if(!screen&&expanded)expand(false);
  const pick=useRef(choose);
  const [localNotice,setLocalNotice]=useState("");
  const notice=seatNotice||localNotice;
  const say=(message:string)=>{if(notify)notify(message);else setLocalNotice(message);};
  const sayRef=useRef(say);
  const peopleRef=useRef(people);
  function sit(n:number){
    walk(false);stage.current?.walk(false);stage.current?.highlight(n);
    const person=peopleRef.current.find(p=>p.seat===n);
    if(person?.mine){sayRef.current("هاد مقعدك "+n);return;}
    if(person){sayRef.current("مقعد "+n+" مشغول");return;}
    if(manager){sayRef.current("مقعد "+n+" فارغ");return;}
    pick.current(n);
  }
  const sitRef=useRef(sit);
  useEffect(()=>{sayRef.current=say;peopleRef.current=people;sitRef.current=sit;});
  function toggle(){const next=!walking;if(next)expand(false);stage.current?.walk(next);walk(next);}

  const [loaded,ready]=useState(false);
  useEffect(()=>{pick.current=choose;},[choose]);
  useEffect(()=>{
    let active=true;
    if(simple)return;
    void import("./campus-seats").then(({seating})=>{
      if(active&&canvas.current){stage.current=seating(canvas.current,n=>sitRef.current(n),()=>fallback(true),p=>{if(position)position.current=p;});ready(true);}
    }).catch(()=>{if(active)fallback(true);});
    return ()=>{active=false;stage.current?.dispose();stage.current=null;};
  },[simple,position]);
  useEffect(()=>{
    const el=surface.current;
    if(!el)return;
    if(simple||isExpanded||!screen){
      el.style.visibility="";
      el.style.pointerEvents="";
      delete el.dataset.screenVisible;
      return;
    }
    let raf=0;
    let active=true;
    const sync=()=>{
      if(!active||!surface.current)return;
      const rect=stage.current?.screen();
      if(rect){
        surface.current.style.visibility="";
        surface.current.style.pointerEvents="";
        surface.current.dataset.screenVisible="1";
        const bounds=[rect.left,rect.top,rect.width,rect.height].map(v=>v.toFixed(5)).join(",");
        if(surface.current.dataset.projection!==bounds){
          surface.current.dataset.projection=bounds;
          for(const key of ["left","top","width","height"] as const)
            surface.current.style.setProperty("--"+key,rect[key]*100+"%");
        }
      }else if(loaded){
        surface.current.style.visibility="hidden";
        surface.current.style.pointerEvents="none";
        surface.current.dataset.screenVisible="0";
      }
    };
    sync();
    if(walking){
      const tick=()=>{if(!active)return;sync();raf=requestAnimationFrame(tick);};
      raf=requestAnimationFrame(tick);
    }
    return ()=>{active=false;cancelAnimationFrame(raf);};
  },[simple,loaded,screen,walking,isExpanded]);
  const shown=useMemo(()=>pendingSeat&&pendingSeat!==mine?people.some(p=>p.mine)?people.map(p=>p.mine?{...p,seat:pendingSeat}:p):[...people,{seat:pendingSeat,mine:true,teacher:false,signal:"",zoom:false}]:people,[people,pendingSeat,mine]);
  useEffect(()=>{if(loaded)stage.current?.draw(shown,offset);},[shown,loaded,offset]);
  const last=Math.max(1,...people.map(p=>p.seat||0));
  return <section className="space-y-2 rounded-xl bg-[#10253c] p-3 text-sm text-white">
    <div className="flex flex-wrap justify-between gap-2"><b>الموجودون الآن · {people.length}</b>
    {people.some(p=>p.teacher)&&<span className="text-teal-200">المحاضر أو المشرف موجود</span>}
    {!manager&&<b className="text-amber-200">{mine?"مقعدك "+mine:"متابعة دون مقعد"}</b>}</div>
    <div className={simple?"relative":"relative isolate overflow-hidden rounded-xl"+(isExpanded?" min-h-[62dvh]":"")}>
      {!simple&&<canvas ref={canvas} className="block w-full rounded-xl" aria-label="مقاعد القاعة المباشرة"/>}
      {screen&&<div key="lecture-screen" ref={surface} aria-label="شاشة قاعة المحاضرة"
        className={simple?"relative h-[62dvh] w-full overflow-hidden rounded-xl border border-amber-200/35 bg-slate-950":
          isExpanded?"absolute inset-0 z-10 overflow-hidden rounded-xl border border-amber-200/35 bg-slate-950":
          "absolute left-[var(--left,31.4%)] top-[var(--top,9.1%)] h-[var(--height,26.7%)] w-[var(--width,37.2%)] overflow-hidden rounded border border-amber-200/45 bg-slate-950 shadow-lg"}>
        {screen}
      </div>}
    </div>
    {!simple&&(loaded||screen)&&<div className="flex flex-wrap gap-2">
      {!manager&&loaded&&<button type="button" className={btn} onClick={toggle}>{walking?(mine?"اجلس في مقعدك":"عرض القاعة"):"تجوّل بين المقاعد"}</button>}
      {screen&&<button type="button" aria-pressed={isExpanded} className={btn}
        onClick={()=>{if(walking){stage.current?.walk(false);walk(false);}expand(v=>!v);}}>
        {isExpanded?"العودة إلى المقاعد":"تكبير شاشة المحاضرة"}
      </button>}
      {!manager&&loaded&&walking&&<><span>اضغط مطوّلًا للسير في الممر أو اختر كرسيًا للجلوس. يبقى مقعدك محجوزًا.</span>
        {Object.entries({forward:"↑ للأمام",back:"↓ للخلف",right:"→ يمين",left:"← يسار"}).map(([key,label])=>
          <button key={key} className={btn+" touch-none select-none"} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);stage.current?.move(key)}}
            onLostPointerCapture={()=>stage.current?.move("")} onKeyDown={()=>stage.current?.move(key)} onKeyUp={()=>stage.current?.move("")} onBlur={()=>stage.current?.move("")}>{label}</button>)}</>}
    </div>}
    <p>{manager?"حالة المقاعد":"اختر كرسيًا فارغًا أو رقمه · مقعدك بالذهبي"}{people.some(p=>p.peer)?" · الأسماء للمشاركين المؤكّدين فقط":" · المقاعد بأرقامها"}</p>
    {notice&&<p role="status" aria-live="polite" className="rounded-lg bg-amber-200 px-3 py-2 font-bold text-slate-900">{notice}</p>}
    <div dir="ltr" className="grid grid-cols-6 gap-1">{Array.from({length:Math.min(24,250-offset)},(_,i)=>{
      const n=i+offset+1,p=people.find(person=>person.seat===n);
      return <button type="button" key={n} onClick={()=>sit(n)} aria-disabled={manager||!!p}
        onPointerEnter={()=>stage.current?.highlight(n)} onPointerDown={()=>stage.current?.highlight(n)} onPointerLeave={()=>stage.current?.highlight(0)}
        aria-label={"مقعد "+n+(p?.mine?" لك":p?" مشغول":" فارغ")}
        className={"rounded py-2 "+(pendingSeat===n?"bg-amber-400 text-slate-900 ring-2 ring-amber-200":p?.mine?"bg-amber-200 text-slate-900":p?"bg-teal-700":"bg-white/10 hover:bg-white/25")}>{n}{p?.signal?" •":""}</button>;
    })}</div>
    {page>0&&<button className={btn} onClick={()=>{if(walking)toggle();turn(page-1)}}>السابق</button>}
    {offset+24<=last&&<button className={btn} onClick={()=>{if(walking)toggle();turn(page+1)}}>صفوف أخرى</button>}
    {people.filter(p=>p.signal).map(p=><p key={p.seat}>مقعد {p.seat} · {gestures[p.signal]}</p>)}
  </section>;
}
type Choice={id:string;title:string};
function Space({place,scope,close}:{place:string;scope:string;close:()=>void}){
  const [signal,set]=useState("");
  const {room,error,choose,pendingSeat,seatNotice,notify}=useRoom(path,place,scope,0,signal,false);
  return <div className="space-y-2 text-slate-900">
    {error&&<p role="alert">{error}</p>}
    {room&&<><Seats people={room.people} choose={choose} pendingSeat={pendingSeat} seatNotice={seatNotice} notify={notify}/>
    <div className="flex flex-wrap gap-2">{Object.entries({wave:"تحية",ready:"جاهز",help:"أحتاج مساعدة",applause:"تصفيق"}).map(([k,v])=>
      <button key={k} aria-pressed={signal===k} className={btn} onClick={()=>set(k===signal?"":k)}>{signal===k?"إلغاء · ":""}{v}</button>)}</div></>}
    <button className="underline" onClick={close}>مغادرة الجلسة</button>
  </div>;
}
export function SharedSpace({place,programs=[]}:{place:string;programs?:Program[]}){
  const [scope,set]=useState("");
  const [meetings,list]=useState<Choice[]>();
  const [message,report]=useState("");
  const privateRoom=place==="meetings";
  const common=["library","career","lounge","international"].includes(place);
  const choices=privateRoom?meetings:common?[{id:"commons",title:"المساحة المشتركة"}]:programs.filter(p=>!p.applicantOnly);
  async function load(){
    try{const r=await fetch(path+"?meetings=1",{cache:"no-store"});if(!r.ok)throw Error();list((await r.json()).choices);}
    catch{report("تعذّر تحميل المواعيد. تحقّق من حساب الإشراف.");}
  }
  if(scope)return <Space key={scope} scope={scope} place={place} close={()=>set("")}/>;
  return <details className="my-2 rounded-xl border bg-white p-3 text-sm text-slate-900">
    <summary className="cursor-pointer font-bold">{privateRoom?"لقاء خاص مع المشرف":"التفاعل المباشر مع الحاضرين"}</summary>
    <p className="my-2">{privateRoom?"للطالب والمشرف المعيّن فقط":common?"للحسابات الطلابية المؤكّدة":"للمؤهلين في نفس البرنامج"} · يظهر رقم المقعد والإشارات فقط.</p>
    {privateRoom&&!meetings&&<button className={btn} onClick={()=>void load()}>عرض لقاءاتي</button>} {message}
    {choices?.map(c=><button key={c.id} className={btn+" m-1"} onClick={()=>set(c.id)}>دخول · {c.title}</button>)}
    {choices?.length===0&&<p>لا توجد جلسة لهذا الحساب.</p>}
  </details>;
}
type Stats={users:number;guests:number;students:number;staff:number;floors:number[];places:{place:string;count:number;help:number;problems:number}[];sessions:{id:string;title:string;students:number;managers:number;hands:number;zoom:number}[]};
const names:Record<string,string>={ground:"البهو والمكاتب",first:"الممر الأكاديمي",second:"ممر الأنشطة",library:"المكتبة",directory:"العرض الخفيف"};
export function LiveAdmin(){
  const [stats,show]=useState<Stats>();
  const [error,report]=useState(false);
  useEffect(()=>{
    const c=new AbortController();
    let timer=0;
    async function refresh(){
      try{const r=await fetch(path,{cache:"no-store",signal:c.signal});if(!r.ok)throw Error();
        const data=await r.json();if(!c.signal.aborted){show(data);report(false);}
      }catch{if(!c.signal.aborted){show(undefined);report(true);}}
      if(!c.signal.aborted)timer=window.setTimeout(refresh,12000);
    }
    void refresh();return ()=>{c.abort();clearTimeout(timer);};
  },[]);
  const placeName=(id:string)=>names[id]||halls.find(h=>h.id===id)?.role||id;
  const active=stats?.places.filter(p=>p.count>0||p.help>0||p.problems>0)||[];
  const quiet=stats?.places.filter(p=>!p.count&&!p.help&&!p.problems)||[];
  const numberCard=(label:string,value:number)=>(
    <div key={label} className="rounded-2xl bg-white/10 p-3 text-center">
      <b className="block text-2xl font-black text-amber-200">{value}</b><span className="text-xs font-bold text-slate-200">{label}</span>
    </div>);
  return <section className="space-y-3 rounded-2xl bg-slate-900 p-3 text-sm text-white sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-black text-amber-200">المقر الآن · آخر ٣٥ ثانية</h3>
      <span className="rounded-full bg-teal-800 px-3 py-1 text-xs font-bold">تحديث تلقائي</span>
    </div>
    {error?<p className="rounded-xl bg-red-950 p-3">تعذّر الاتصال بخدمة الحضور</p>:!stats?<p className="rounded-xl bg-white/10 p-3">جارٍ الاتصال…</p>:<>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {numberCard("المتصلون",stats.users)}{numberCard("زوار",stats.guests)}{numberCard("طلاب",stats.students)}{numberCard("الطاقم",stats.staff)}
    </div>
    <div className="grid grid-cols-3 gap-2">
      {numberCard("الأرضي",stats.floors[0]||0)}{numberCard("الأول",stats.floors[1]||0)}{numberCard("الثاني",stats.floors[2]||0)}
    </div>
    <h4 className="font-black text-teal-200">القاعات والمكاتب النشطة · {active.length}</h4>
    {active.length?<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {active.map(p=><article key={p.place} className="rounded-2xl bg-white/10 p-3">
        <div className="flex items-start justify-between gap-2"><b>{placeName(p.place)}</b><b className="text-xl text-amber-200">{p.count}</b></div>
        <div className="mt-2 flex flex-wrap gap-1 text-xs font-bold">
          <span className="rounded-full bg-teal-800 px-2 py-1">{p.count?"نشطة":"بلا حاضرين"}</span>
          {p.help>0&&<span className="rounded-full bg-amber-200 px-2 py-1 text-slate-900">مساعدة {p.help}</span>}
          {p.problems>0&&<span className="rounded-full bg-red-200 px-2 py-1 text-red-950">تعذّر تحميل البيانات {p.problems}</span>}
        </div>
      </article>)}
    </div>:<p className="rounded-xl bg-white/10 p-3">لا قاعات نشطة الآن.</p>}
    {quiet.length>0&&<details className="rounded-2xl bg-white/5 p-3">
      <summary className="min-h-11 cursor-pointer font-bold">القاعات الفارغة · {quiet.length}</summary>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {quiet.map(p=><span key={p.place} className="rounded-full bg-white/10 px-2.5 py-1.5 text-xs">{placeName(p.place)} · 0</span>)}
      </div>
    </details>}
    <h4 className="font-black text-teal-200">اللقاءات الجارية والقريبة · {stats.sessions.length}</h4>
    {stats.sessions.length?<div className="grid gap-2 sm:grid-cols-2">
      {stats.sessions.map(s=><article key={s.id} className="rounded-2xl bg-white/10 p-3">
        <b className="block">{s.title}</b>
        <div className="mt-2 grid grid-cols-2 gap-1.5 text-center text-xs">
          <span className="rounded-lg bg-white/10 p-2">طلاب <b className="block text-base">{s.students}</b></span>
          <span className="rounded-lg bg-white/10 p-2">محاضرون وإدارة <b className="block text-base">{s.managers}</b></span>
          <span className="rounded-lg bg-white/10 p-2">أيدٍ مرفوعة <b className="block text-base">{s.hands}</b></span>
          <span className="rounded-lg bg-white/10 p-2">Zoom بالمتصفح <b className="block text-base">{s.zoom}</b></span>
        </div>
      </article>)}
    </div>:<p className="rounded-xl bg-white/10 p-3">لا لقاءات جارية أو قريبة.</p>}
    <small className="block text-slate-300">الأعداد تقديرية حسب اتصال المتصفح ولا تعتمد الحضور الرسمي.</small></>}
  </section>;
}
