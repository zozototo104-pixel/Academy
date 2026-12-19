"use client";
import {useEffect,useState} from "react";
import type {Profile} from "../../lib/campus-hub";
import {visits} from "../../lib/campus-intents";
import {directory,halls} from "./campus-data";

export type HubState={profiles:Record<string,Profile>;tickets:{id:string;subject:string;campusReply?:{body:string}|null;email?:string;message?:string;status:string}[];news:Record<string,string>;totals:Record<string,string>;month:string};
const path="/api/campus/hub";
const btn="rounded-lg bg-teal-800 px-3 py-2 text-sm text-white disabled:opacity-50";
const field="w-full rounded-lg border bg-white p-2 text-slate-900";
const statuses:Record<string,string>={NEW:"جديد",IN_PROGRESS:"قيد المراجعة",CONTACTED:"تم التواصل",CLOSED:"مغلق"};
async function request(body?:object,admin=false){
  const res=await fetch(path+(admin?"?admin=1":""),{cache:"no-store",...(body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{})});
  const result=await res.json();
  if(!res.ok) throw Error(result.error||"تعذر الاتصال");
  return result;
}
export function track(desk:string,event:string){void request({desk,action:"event",event}).catch(()=>null);}
export function useHub(data:unknown){
  const [state,show]=useState<{owner:unknown;state:HubState}>();
  useEffect(()=>{
    let current=true;
    if(data) void request().then(s=>{if(current)show({owner:data,state:s});}).catch(()=>{if(current)show(undefined);});
    return ()=>{current=false;};
  },[data]);
  return data && state?.owner===data ? state?.state : undefined;
}
export function Review({desk,intent,rate=false,tickets,service}:{service?:string;intent?:string;desk:string;rate?:boolean;tickets?:HubState["tickets"]}){
  const [message,set]=useState("");
  const [recent,view]=useState<HubState["tickets"]>();
  const [why,reason]=useState("");
  const [busy,wait]=useState(false);
  const [done,finish]=useState(false);
  async function send(body:object){
    wait(true);
    try{const r=await request({...body,desk});finish(true);set(rate?"شكرًا لتقييمك":"رقم طلب المتابعة · "+r.id);}
    catch(e){set(e instanceof Error?e.message:"تعذّر الإرسال");}
    finally{wait(false);}
  }
  if(rate)return <div className="my-2 flex flex-wrap items-center gap-2 text-xs">{!done&&<>هل أفادك الرد؟
    <button disabled={busy} className="underline" onClick={()=>void send({action:"event",event:"positive"})}>نعم</button>
    <select aria-label="سبب عدم الاستفادة" className="rounded bg-white p-1 text-slate-900" value={why} onChange={e=>reason(e.target.value)}>
      <option value="">أحتاج توضيحًا</option><option value="incomplete">خطوة ناقصة</option><option value="accuracy">معلومة غير دقيقة</option><option value="broken">الخدمة لم تفتح</option>
    </select>
    <button className="underline" disabled={busy} onClick={()=>void send({action:"event",event:"negative",reason:why,intent})}>تقييم سلبي بلا نص السؤال</button>
    </>}{message}</div>;
  return <details className="my-2 text-sm"><summary className={service?"cursor-pointer font-bold text-teal-900":"cursor-pointer text-amber-200"}>{service||"طلب مراجعة بشرية أو شكوى"} · متابعة طلباتي</summary>
    <button type="button" className="my-2 underline" onClick={()=>void request().then(data=>view(data.tickets)).catch(()=>set("تعذّر تحديث الطلبات."))}>تحديث الردود</button>
    {(recent||tickets)?.map(t=><div key={t.id} className="my-2 border-b p-2">{t.subject} · {statuses[t.status]} · <bdi>{t.id}</bdi>
      {t.campusReply&&<p className="whitespace-pre-wrap break-words rounded bg-teal-50 p-2 text-teal-950">رد الإدارة · {t.campusReply.body}</p>}</div>)}
    {!done&&<form className="my-2 space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void send({action:"ticket",message:f.get("message"),complaint:f.has("complaint")});}}>
      <p>للحساب المؤكّد. يصل للإدارة نص الطلب وبريد حسابك. اترك الأكواد والبيانات الحساسة خارج الطلب. للزائر <a className="underline" href="/contact" target="_blank" rel="noopener noreferrer">صفحة التواصل ↗</a></p>
      <textarea className={field} name="message" required maxLength={1200} placeholder={service||"ما الذي تحتاج مراجعته؟"}/>
      <label><input type="checkbox" name="complaint"/> شكوى</label> <button className={btn} disabled={busy}>إرسال للإدارة</button>
    </form>}<p role="status">{message}</p>
  </details>;
}
const events:Record<string,string>={visit:"دخول المقر",submitted:"إشارات إتمام الطلب داخل المقر",apply:"فتح طلب التحاق",service:"فتح خدمة",payment:"فتح مركز الدفع",ai:"ردود بالذكاء",records:"ردود من السجلات",positive:"مفيد",negative:"يحتاج توضيحًا",incomplete:"خطوات ناقصة",accuracy:"دقة المعلومة",broken:"تعذّر الفتح"};
export function ManageHub(){
  const [desk,pick]=useState("reception");
  const [state,show]=useState<HubState>();
  const [note,set]=useState("");
  const [busy,wait]=useState(false);
  async function load(body?:object){
    wait(true);set("");
    try{if(body)await request({...body,desk});show(await request(undefined,true));if(body)set("تم الحفظ");}
    catch(e){set(e instanceof Error?e.message:"تعذر الاتصال");}
    finally{wait(false);}
  }
  const p=state?.profiles[desk];
  return <details className="rounded-xl bg-white p-3" onToggle={e=>{if(e.target===e.currentTarget&&e.currentTarget.open&&!state)void load();}}>
    <summary className="cursor-pointer font-bold">إدارة المقر والموظفين والمراجعات</summary>
    <button disabled={busy} className={btn} type="button" onClick={()=>void load()}>تحديث</button> {note}
    {state&&<fieldset disabled={busy} className="space-y-3">
      <select className={field} value={desk} onChange={e=>pick(e.target.value)}>{[...directory,...halls].map(s=><option key={s.id} value={s.id}>{s.role}</option>)}</select>
      <form key={desk+JSON.stringify(p)+state.news[desk]} className="space-y-2" onSubmit={e=>{
        e.preventDefault();const f=new FormData(e.currentTarget);
        const faq=String(f.get("faq")).split("\n").map(s=>{const [q,...a]=s.split("|");return {q,a:a.join("|")};});
        const action=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
        void load(action==="news"?{action,text:f.get("text")}:{action:"profile",faq,voiceGender:f.get("voiceGender"),name:f.get("name"),pitch:Number(f.get("pitch")),tint:f.get("tint"),ai:f.has("ai"),voice:f.has("voice"),instructions:f.get("instructions")});
      }}>
        <textarea name="text" placeholder="إعلان عام أو موعد فعالية · امسح النص لإلغاء النشر" maxLength={1000} defaultValue={state.news[desk]} className={field}/><button value="news" className={btn}>نشر إعلان المكان</button>
        {directory.some(d=>d.id===desk)&&<>
          <input className={field} name="name" placeholder="اسم الموظف الافتراضي" maxLength={60} defaultValue={p?.name}/>
          <label>الزي <input type="color" name="tint" defaultValue={p?.tint||"#27445b"}/></label>
          <label className="block">صوت Gemini Live <select className={field} name="voiceGender" defaultValue={p?.voiceGender||""}>
            <option value="">حسب شخصية المكتب</option><option value="male">رجل</option><option value="female">امرأة</option>
          </select></label>
          <label> طبقة صوت المتصفح <select name="pitch" defaultValue={p?.pitch||1}><option value="0.85">منخفضة</option><option value="1">طبيعية</option><option value="1.15">مرتفعة</option></select></label>
          <label><input type="checkbox" name="voice" defaultChecked={p?.voice??true}/> صوت للحسابات المفعّلة</label>
          <label><input type="checkbox" name="ai" defaultChecked={p?.ai??true}/> ذكاء المنصة</label>
          <textarea className={field} name="instructions" defaultValue={p?.instructions} maxLength={600} placeholder="تعليمات الشرح المرسلة للمزوّد · بدون أسرار"/>
          <textarea className={field} name="faq" defaultValue={p?.faq.map(a=>a.q+"|"+a.a).join("\n")} placeholder="حتى 10 أسئلة عامة، سطر لكل سؤال | الجواب المعتمد"/>
          <button value="profile" className={btn}>حفظ إعدادات الموظف</button>
        </>}
      </form>
      <details><summary>نشاط المقر · {state.month}</summary><p>الزيارات والفتحات والتقييمات مؤشرات من المتصفح. فتح الطلب لا يؤكد تسجيلًا أو سدادًا.</p>
        {Object.entries(state.totals).map(([key,n])=>{const [id,event,topic]=key.split("_");return <p key={key}>{directory.find(d=>d.id===id)?.role} · {events[event]} {visits.find(v=>v.id===topic)?.label} · {n}</p>;})}</details>
      <b>طلبات المقر المفتوحة · {state.tickets.length}</b>
      {state.tickets.map(t=><article key={t.id} className="rounded-lg border p-2"><b>{t.subject} · {statuses[t.status]}</b><p>{t.email} · {t.id}</p><p className="whitespace-pre-wrap break-words">{t.message}</p>
        <form className="my-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);if(window.confirm("حفظ الرد وإظهاره لصاحب الطلب في المقر؟"))void load({action:"reply",id:t.id,message:f.get("response")});}}>
          <textarea key={t.campusReply?.body} className={field} name="response" maxLength={1800} required defaultValue={t.campusReply?.body} placeholder="رد خاص لصاحب الطلب"/>
          <button className={btn}>{t.campusReply?"تحديث الرد":"إرسال الرد داخل المقر"}</button>
        </form>
        {["IN_PROGRESS","CONTACTED","CLOSED"].map(status=><button type="button" className={btn+" m-1"} key={status} onClick={()=>{if(status!=="CLOSED"||window.confirm("إغلاق الطلب؟"))void load({action:"status",status,id:t.id});}}>{statuses[status]}</button>)}</article>)}
    </fieldset>}
  </details>;
}
