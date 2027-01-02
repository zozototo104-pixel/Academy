"use client";
import {useEffect,useRef,useState} from "react";
import type {Profile} from "../../lib/campus-hub";
import {visits} from "../../lib/campus-intents";
import {directory,halls} from "./campus-data";

export type HubState={profiles:Record<string,Profile>;tickets:{id:string;createdAt?:string;subject:string;campusReply?:{body:string}|null;email?:string;message?:string;status:string}[];news:Record<string,string>;totals:Record<string,string>;month:string};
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
  const inFlight=useRef(false);
  async function send(body:{action:string;[key:string]:unknown}){
    if(inFlight.current)return;
    const isTicket=body.action==="ticket";
    if(isTicket && !window.confirm("تأكيد إرسال الطلب إلى الإدارة؟"))return;
    const beforeIds=new Set((recent||tickets||[]).map(t=>t.id));
    const startedAt=Date.now();
    inFlight.current=true;
    wait(true);
    try{
      const r=await request({...body,desk});
      finish(true);
      set(rate?"شكرًا لتقييمك":"رقم طلب المتابعة · "+r.id+(r.duplicate?" (أُضيف إلى طلبك المفتوح)":""));
      if(isTicket){
        await request().then(data=>{if(Array.isArray(data?.tickets))view(data.tickets);}).catch(()=>{});
      }
    }
    catch(e){
      if(isTicket){
        try{
          const fresh=await request();
          if(Array.isArray(fresh?.tickets)){
            view(fresh.tickets);
            const role=[...directory,...halls].find(d=>d.id===desk)?.role;
            const matched=(fresh.tickets as HubState["tickets"]).find(t=>
              !beforeIds.has(t.id) || (role && t.subject.includes(role) && t.createdAt && Date.parse(t.createdAt)>=startedAt-15000));
            if(matched){
              finish(true);
              set("تبيّن بعد التحقق من السجل الرسمي أن طلبك محفوظ برقم · "+matched.id+" ("+(statuses[matched.status]||matched.status)+")؛ لم يُكرَّر الإرسال.");
              return;
            }
          }
        }catch{/* keep honest failure message below */}
      }
      set(e instanceof Error?e.message:"تعذّر الإرسال. حدّث الردود وتحقق من السجل قبل إعادة الإرسال.");
    }
    finally{inFlight.current=false;wait(false);}
  }
  if(rate)return <div className="my-2 flex flex-wrap items-center gap-2 text-xs">{!done&&<>هل أفادك الرد؟
    <button disabled={busy} className="underline" onClick={()=>void send({action:"event",event:"positive"})}>نعم</button>
    <select aria-label="سبب عدم الاستفادة" className="rounded bg-white p-1 text-slate-900" value={why} onChange={e=>reason(e.target.value)}>
      <option value="">أحتاج توضيحًا</option><option value="incomplete">خطوة ناقصة</option><option value="accuracy">معلومة غير دقيقة</option><option value="broken">الخدمة لم تفتح</option>
    </select>
    <button className="underline" disabled={busy} onClick={()=>void send({action:"event",event:"negative",reason:why,intent})}>تقييم سلبي بلا نص السؤال</button>
    </>}{message}</div>;
  return <details data-campus-review className="my-2 text-sm"><summary className={service?"cursor-pointer font-bold text-teal-900":"cursor-pointer text-amber-200"}>{service||"طلب مراجعة بشرية أو شكوى"} · متابعة طلباتي</summary>
    <button type="button" className="my-2 underline" onClick={()=>void request().then(data=>view(data.tickets)).catch(()=>set("تعذّر تحديث الطلبات."))}>تحديث الردود</button>
    {(recent||tickets)?.map(t=><div key={t.id} className="my-2 border-b p-2">{t.subject} · {statuses[t.status]} · <bdi>{t.id}</bdi>
      {t.campusReply&&<p className="whitespace-pre-wrap break-words rounded bg-teal-50 p-2 text-teal-950">رد الإدارة · {t.campusReply.body}</p>}</div>)}
    {!done&&<form className="my-2 space-y-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void send({action:"ticket",message:f.get("message"),complaint:f.has("complaint")});}}>
      <p>يصل للإدارة نص الطلب وبريد حسابك. اترك الأكواد والبيانات الحساسة خارج الطلب. للزائر <a className="underline" href="/contact" target="_blank" rel="noopener noreferrer">صفحة التواصل ↗</a></p>
      <textarea className={field} name="message" required maxLength={1200} placeholder={service||"ما الذي تحتاج مراجعته؟"}/>
      <label><input type="checkbox" name="complaint"/> شكوى</label> <button className={btn} disabled={busy}>إرسال للإدارة</button>
    </form>}<p role="status">{message}</p>
  </details>;
}
const events:Record<string,string>={visit:"دخول المقر",submitted:"إشارات إتمام الطلب داخل المقر",apply:"فتح طلب التحاق",service:"فتح خدمة",payment:"فتح مركز الدفع",ai:"ردود بالذكاء",records:"ردود من السجلات",positive:"مفيد",negative:"يحتاج توضيحًا",incomplete:"خطوات ناقصة",accuracy:"دقة المعلومة",broken:"تعذّر الفتح"};
export function ManageHub({section="all"}:{section?:"all"|"staff"|"requests"|"announcements"}){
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
  useEffect(()=>{if(!state&&!busy)void load();},[]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  const p=state?.profiles[desk];
  const staff=section==="all"||section==="staff", announcements=section==="all"||section==="announcements", requests=section==="all"||section==="requests";
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <button disabled={busy} className={btn+" min-h-11"} type="button" onClick={()=>void load()}>تحديث</button>
      <span role="status" className="font-bold">{note}</span>
      {!state&&<span>جارٍ التحميل…</span>}
    </div>
    {state&&<fieldset disabled={busy} className="min-w-0 space-y-3">
      {(staff||announcements)&&<>
      <div className="rounded-2xl border bg-white p-3 shadow-sm sm:p-4">
      <label className="mb-2 block font-black">المكتب أو القاعة</label>
      <select aria-label="المكتب أو القاعة" className={field+" min-h-11"} value={desk} onChange={e=>pick(e.target.value)}>{[...directory,...halls].map(s=><option key={s.id} value={s.id}>{s.role}</option>)}</select>
      <form key={desk+JSON.stringify(p)+state.news[desk]} className="mt-3 space-y-3" onSubmit={e=>{
        e.preventDefault();const f=new FormData(e.currentTarget);
        const faq=String(f.get("faq")).split("\n").map(s=>{const [q,...a]=s.split("|");return {q,a:a.join("|")};});
        const action=(e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
        void load(action==="news"?{action,text:f.get("text")}:{action:"profile",
          faq:f.get("faq")===null?(p?.faq||[]):faq,
          voiceGender:f.get("voiceGender")??p?.voiceGender,name:f.get("name")??p?.name,
          pitch:f.get("pitch")===null?(p?.pitch||1):Number(f.get("pitch")),tint:f.get("tint")??p?.tint,
          ai:f.get("name")===null?(p?.ai??true):f.has("ai"),voice:f.get("name")===null?(p?.voice??true):f.has("voice"),
          instructions:f.get("instructions")??p?.instructions});
      }}>
        {announcements&&<details className="rounded-xl bg-slate-50 p-3">
          <summary className="min-h-11 cursor-pointer font-bold">إعلان المكان{state.news[desk]?" · منشور":""}</summary>
          <textarea name="text" placeholder="إعلان عام أو موعد فعالية · امسح النص لإلغاء النشر" maxLength={1000} defaultValue={state.news[desk]} className={field}/>
          <button value="news" className={btn+" mt-2 min-h-11"}>نشر إعلان المكان</button>
        </details>}
        {staff&&directory.some(d=>d.id===desk)&&<>
          <input className={field+" min-h-11"} name="name" placeholder="اسم الموظف الافتراضي" maxLength={60} defaultValue={p?.name}/>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="rounded-xl bg-slate-50 p-3">الزي <input type="color" name="tint" defaultValue={p?.tint||"#27445b"}/></label>
            <label className="rounded-xl bg-slate-50 p-3">صوت Gemini Live <select className={field+" mt-1 min-h-11"} name="voiceGender" defaultValue={p?.voiceGender||""}>
              <option value="">حسب شخصية المكتب</option><option value="male">رجل</option><option value="female">امرأة</option>
            </select></label>
            <label className="rounded-xl bg-slate-50 p-3">طبقة صوت المتصفح <select className={field+" mt-1 min-h-11"} name="pitch" defaultValue={p?.pitch||1}><option value="0.85">منخفضة</option><option value="1">طبيعية</option><option value="1.15">مرتفعة</option></select></label>
            <div className="space-y-2 rounded-xl bg-slate-50 p-3">
              <label className="block"><input type="checkbox" name="voice" defaultChecked={p?.voice??true}/> صوت للحسابات المفعّلة</label>
              <label className="block"><input type="checkbox" name="ai" defaultChecked={p?.ai??true}/> ذكاء المنصة</label>
            </div>
          </div>
          <details className="rounded-xl bg-slate-50 p-3"><summary className="min-h-11 cursor-pointer font-bold">تعليمات الشرح</summary>
            <textarea className={field} name="instructions" defaultValue={p?.instructions} maxLength={600} placeholder="تعليمات الشرح المرسلة للمزوّد · بدون أسرار"/></details>
          {announcements&&<details className="rounded-xl bg-slate-50 p-3"><summary className="min-h-11 cursor-pointer font-bold">الأسئلة المعتمدة · {p?.faq.length||0}</summary>
            <textarea className={field} name="faq" defaultValue={p?.faq.map(a=>a.q+"|"+a.a).join("\n")} placeholder="حتى 10 أسئلة عامة، سطر لكل سؤال | الجواب المعتمد"/></details>}
          <button value="profile" className={btn+" min-h-11 w-full sm:w-auto"}>حفظ إعدادات الموظف</button>
        </>}
        {announcements&&!staff&&directory.some(d=>d.id===desk)&&<button value="profile" className={btn+" min-h-11 w-full sm:w-auto"}>حفظ الأسئلة المعتمدة</button>}
      </form>
      </div>
      {announcements&&<details className="rounded-2xl border bg-white p-3 shadow-sm sm:p-4"><summary className="min-h-11 cursor-pointer font-black">نشاط المقر · {state.month}</summary>
        <p className="my-2">الزيارات والفتحات والتقييمات مؤشرات من المتصفح. فتح الطلب لا يؤكد تسجيلًا أو سدادًا.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(state.totals).map(([key,n])=>{const [id,event,topic]=key.split("_");return <div key={key} className="rounded-xl bg-slate-50 p-3"><b className="block text-lg">{n}</b>{directory.find(d=>d.id===id)?.role} · {events[event]} {visits.find(v=>v.id===topic)?.label}</div>;})}
        </div>
        {!Object.keys(state.totals).length&&<p>لا نشاط مسجل هذا الشهر.</p>}
      </details>}
      </>}
      {requests&&<>
      <h3 className="text-base font-black">طلبات المقر المفتوحة · {state.tickets.length}</h3>
      {!state.tickets.length&&<p className="rounded-2xl border bg-white p-4">لا طلبات مفتوحة الآن.</p>}
      <div className="grid w-full gap-3 xl:grid-cols-2">
      {state.tickets.map(t=><details key={t.id} className="min-w-0 rounded-2xl border bg-white p-3 shadow-sm sm:p-4">
        <summary className="min-h-11 cursor-pointer"><b>{t.subject}</b> <span className="rounded-full bg-teal-50 px-2 py-1 text-xs font-bold text-teal-900">{statuses[t.status]}</span></summary>
        <p className="mt-2 break-words text-slate-600"><bdi>{t.email}</bdi> · <bdi>{t.id}</bdi>{t.createdAt?" · "+new Date(t.createdAt).toLocaleString("ar",{timeZone:"Asia/Gaza"}):""}</p>
        <p className="whitespace-pre-wrap break-words rounded-xl bg-slate-50 p-3">{t.message}</p>
        <form className="my-2" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);if(window.confirm("حفظ الرد وإظهاره لصاحب الطلب في المقر؟"))void load({action:"reply",id:t.id,message:f.get("response")});}}>
          <textarea key={t.campusReply?.body} className={field} name="response" maxLength={1800} required defaultValue={t.campusReply?.body} placeholder="رد خاص لصاحب الطلب"/>
          <button className={btn+" mt-2 min-h-11"}>{t.campusReply?"تحديث الرد":"إرسال الرد داخل المقر"}</button>
        </form>
        <div className="flex flex-wrap gap-2">
        {["IN_PROGRESS","CONTACTED","CLOSED"].map(status=><button type="button" className={btn+" min-h-11"} key={status} onClick={()=>{if(status!=="CLOSED"||window.confirm("إغلاق الطلب؟"))void load({action:"status",status,id:t.id});}}>{statuses[status]}</button>)}
        </div>
      </details>)}
      </div>
      </>}
    </fieldset>}
  </div>;
}
