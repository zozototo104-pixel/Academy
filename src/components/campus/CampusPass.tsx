"use client";
import { InRoomAction } from "./CampusService";

import { useEffect, useState, type ReactNode } from "react";

type Pass = { geminiLive?:boolean; geminiLiveConfigured?:boolean; restriction?:string|null; automatic?:boolean; annual?:{days:number;cents:number}; signedIn:boolean; canBuy:boolean; active:boolean; waiting:boolean; until:number|null; price:{cents:number;days:number}|null };
const path = "/api/campus/access";
const button = "rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-60";
export function CampusPass({ plan, children, update, disabledOffice }: {disabledOffice?:boolean;plan:"voice"|"library";children?:ReactNode|((geminiLive:boolean)=>ReactNode);update?:()=>void}) {
  const [state,show] = useState<Pass|null>();
  const [refresh,reload] = useState(0);
  const [error,warn] = useState("");
  const [bill,setBill] = useState<{invoice:string;cents:number;days:number}>();
  const [busy,lock] = useState(false);
  const voice = plan === "voice";
  useEffect(()=>{
    let current=true;
    const controller=new AbortController();
    const read=async()=>{
      try {
        const response=await fetch(path+"?plan="+plan,{cache:"no-store",signal:controller.signal});
        if(!response.ok) throw Error();
        const result=await response.json();
        if(current) show(result);
      } catch { if(current) show(null); }
    };
    void read();
    const check=()=>{ if(!document.hidden) void read(); };
    window.addEventListener("focus",check);
    const timer=window.setInterval(check,60000);
    return ()=>{current=false;controller.abort();window.removeEventListener("focus",check);window.clearInterval(timer);};
  },[refresh,plan]);
  async function buy(annual=false) {
    const offer=annual?state?.annual:state?.price;
    if(!offer || busy) return;
    lock(true);warn("");
    try {
      const res=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"buy",plan,annual,...offer})});
      const data=await res.json();
      if(!res.ok) throw Error(data.error || "تعذّر إصدار الفاتورة");
      if(data.days!==offer.days||data.cents!==offer.cents)warn("لديك فاتورة سابقة بشروط مختلفة. راجع المدة والسعر قبل السداد، وتواصل مع الإدارة لتغيير العرض.");
      setBill(data);
    } catch(e) {warn(e instanceof Error ? e.message : "تعذّر الاتصال");} finally {lock(false);}
  }
  if(voice && (state?.signedIn===false || (disabledOffice && !state?.automatic)))return null;
  return <section className="my-3 space-y-2 rounded-xl border border-teal-300/40 bg-[#153349] p-3 text-sm leading-6 text-white">
    <b>{voice?"المحادثة الصوتية الحيّة":"اشتراك قراءة وتحميل جميع الكتب المنشورة"}</b>
    {state===undefined ? <p>جارٍ التحقق…</p> : !state ? <p>تعذّر التحقق من الاشتراك.</p> :
      state.restriction ? <p>{state.restriction} {state.price && <>· {state.price.cents/100} دولار لمدة {state.price.days} يوم </>}<InRoomAction href="/dashboard" className="underline" label="متابعة حالة الحساب"/></p> :
      state.active ? <><p>{state.automatic?"مفعّل تلقائيًا ومجانًا للإدارة مع كل الموظفين":"مفعّل"} {state.until && "حتى "+new Date(state.until).toLocaleString("ar")}</p>{typeof children === "function" ? children(state.geminiLive === true) : children}</> :
      state.waiting ? <p>تم السداد. يبدأ اشتراك الصوت عند تفعيل الإدارة لحسابك.</p> : <>
        <p>{voice?"الصوت يحتاج تفعيل الإدارة لحسابك حتى بعد السداد. الكتابة متاحة دائمًا.":"يمكنك قراءة الكتب التي اختارتها الإدارة مجانًا. الاشتراك يفتح بقية كتب المكتبة والتحميل ضمن حسابك."}</p>
        {voice && !state.geminiLiveConfigured && <p>Gemini Live الخارجي غير مهيأ الآن. لا تشترك خصيصًا لهذه الخدمة قبل تفعيلها من الإدارة؛ الصوت المحلي منفصل عنها.</p>}
        {bill ? <InRoomAction className={button+" inline-block"} href={"/dashboard?tab=payments&invoice="+encodeURIComponent(bill.invoice)} label={"مراجعة الفاتورة وسدادها · "+bill.cents/100+" دولار لمدة "+bill.days+" يوم"}/>
          : state.price ? <><p>{state.price.cents/100} دولار لمدة {state.price.days} يوم · بدون تجديد تلقائي</p>
          {state.canBuy ? <button className={button} disabled={busy} type="button" onClick={()=>buy()}>إنشاء أو عرض فاتورة الاشتراك</button>
          : state.signedIn ? <span>شراء الاشتراك متاح لحسابات الطلاب المؤكدة.</span> : <InRoomAction href="/login" className="underline" label="الدفع بحساب طالب مؤكّد"/>}</> : !state.annual && <p>البيع غير مفعّل حاليًا.</p>}
        {!state.signedIn && !bill && !state.canBuy && !state.price && state.annual && <InRoomAction href="/login" className="underline" label="الدفع بحساب طالب مؤكّد"/>}
        {!bill && state.annual && <button className={button} type="button" disabled={busy||!state.canBuy} onClick={()=>buy(true)}>فاتورة سنة · {state.annual.cents/100}$ · 365 يومًا</button>}
      </>}
    {error && <p role="alert">{error}</p>}
    <button className="mx-2 underline" type="button" onClick={()=>{reload(n=>n+1);warn("");setBill(undefined);update?.();}}>تحديث الصلاحية</button>
  </section>;
}
