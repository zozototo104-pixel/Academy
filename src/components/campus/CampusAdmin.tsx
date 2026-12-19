"use client";

import {LiveAdmin} from "./CampusPresence";
import CampusStudyHall from "./CampusStudyHall";
import {ManageHub} from "./CampusHub";
import { useEffect, useState } from "react";

type Offer = { cents:number; days:number } | null;
type Catalog = { items:{id:string;title:string;program:{titleAr:string};mode:string}[]; more:boolean; kind:string; annual:Offer; library:Offer; voice:Offer };
type Lookup = {account:{id:string;email:string;name:string};voice:{automatic?:boolean;enabled:boolean;manual:boolean;waiting:boolean;receipt?:string;until?:number}};
type Section = "now"|"requests"|"staff"|"study"|"library"|"voice"|"graduation";
const sections:{id:Section;label:string;hint:string}[]=[
  {id:"now",label:"المقر الآن",hint:"الحاضرون والقاعات ببطاقات"},
  {id:"requests",label:"طلبات المراجعة",hint:"الشكاوى والردود"},
  {id:"staff",label:"الموظفون والمكاتب",hint:"الأسماء والزي والصوت والأسئلة"},
  {id:"study",label:"قاعة المذاكرة",hint:"مراقبة الطلاب الآن"},
  {id:"library",label:"المكتبة",hint:"الأسعار وإتاحة الكتب"},
  {id:"voice",label:"الصوت الحي",hint:"السعر وصلاحيات الحسابات"},
  {id:"graduation",label:"الخريجون السابقون",hint:"دعوة وحفل التخرج"},
];
const input = "min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white p-2 text-sm";
const button = "min-h-11 rounded-lg bg-teal-800 px-3 py-2 font-bold text-white disabled:opacity-50";
const card = "min-w-0 rounded-2xl border bg-white p-3 shadow-sm sm:p-4";
const path = "/api/campus/access";

export default function CampusAdmin() {
  const [section,setSection]=useState<Section>("now");
  const [catalog, list] = useState<Catalog>();
  const [account, found] = useState<Lookup>();
  const [busy, lock] = useState(false);
  const [note, report] = useState("");
  const [query, search] = useState("");
  const [offset, page] = useState(0);
  const [email, address] = useState("");
  async function call(url:string, body?:object) {
    const r = await fetch(path+url,{cache:"no-store",...(body ? {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)} : {})});
    const data = await r.json();
    if (!r.ok) throw Error(data.error || "تعذّر الحفظ");
    return data;
  }
  async function run(job:()=>Promise<void>) {
    lock(true); report("");
    try { await job(); } catch(e) { report(e instanceof Error ? e.message : "تعذّر تحميل البيانات"); }
    finally { lock(false); }
  }
  async function load(q:string,start:number,kind=catalog?.kind||"book") {
    const result = await call("?kind="+kind+"&q="+encodeURIComponent(q)+"&skip="+start);
    list(result); page(start); search(q);
  }
  async function lookup() { found(await call("?email="+encodeURIComponent(email.trim()))); }
  function save(body:object, voice=false) {
    void run(async()=>{
      await call("",body);
      if (voice) await lookup(); else await load(query,offset);
      report("تم حفظ التغيير.");
    });
  }
  useEffect(()=>{
    if((section==="library"||section==="voice")&&!catalog&&!busy) void run(()=>load("",0));
  },[section]); // eslint-disable-line react-hooks/exhaustive-deps

  const priceCard=(plan:"library"|"annual"|"voice")=>catalog&&(
    <form key={plan+JSON.stringify(catalog[plan])} className={card+" space-y-3"} onSubmit={e=>{
      e.preventDefault(); const f = new FormData(e.currentTarget);
      save({action:"price",plan:plan==="annual"?"library":plan,annual:plan==="annual",cents:Math.round(Number(f.get("usd"))*100),days:Number(f.get("days"))});
    }}>
      <b className="block">{plan==="voice"?"الصوت الحي":plan==="annual"?"المكتبة السنوية":"المكتبة · شهري أو مخصص"}</b>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1">السعر $
          <input name="usd" type="number" className={input+" w-full"} min="0" step="0.01" max="100000" required defaultValue={(catalog[plan]?.cents??0)/100}/>
        </label>
        <label className="space-y-1">أيام الاشتراك
          <input name="days" className={input+" w-full"} type="number" required min="1" max="366" readOnly={plan==="annual"} defaultValue={plan==="annual"?365:catalog[plan]?.days??30}/>
        </label>
      </div>
      <button className={button+" w-full sm:w-auto"}>حفظ العرض</button>
    </form>
  );

  return <section className="space-y-3 rounded-2xl border border-teal-200 bg-teal-50 p-3 text-sm text-slate-900 sm:p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-lg font-black">المقر الافتراضي</h2>
        <p className="text-slate-600">{sections.find(s=>s.id===section)?.hint}</p>
      </div>
      <a className={button+" inline-flex items-center"} href="/campus?from=admin">دخول المقر ومتابعة الطلاب</a>
    </header>

    <nav aria-label="أقسام المقر الافتراضي" className="grid grid-cols-2 gap-2 min-[460px]:grid-cols-3 lg:grid-cols-7">
      {sections.map(s=><button key={s.id} type="button" aria-pressed={section===s.id}
        onClick={()=>setSection(s.id)}
        className={"min-h-11 rounded-xl border px-2 py-2 font-black "+(section===s.id?"border-teal-800 bg-teal-800 text-white":"border-teal-200 bg-white text-teal-950")}>
        {s.label}
      </button>)}
    </nav>

    <p role="status" className="font-bold">{note}</p>

    {section==="now"&&<LiveAdmin/>}
    {section==="requests"&&<ManageHub section="requests"/>}
    {section==="staff"&&<ManageHub section="staff"/>}
    {section==="study"&&<div className={card}><h3 className="mb-2 font-black">قاعة المذاكرة · مراقبة الطلاب</h3><CampusStudyHall/></div>}

    {section==="graduation"&&<div className="grid gap-3 sm:grid-cols-2">
      <article className={card}>
        <h3 className="font-black">دعوة الخريجين السابقين</h3>
        <p className="mt-2">يُفتح الحفل بحساب صاحب الشهادة السارية.</p>
        <a className={button+" mt-3 inline-flex items-center"} href="/campus/graduation">رابط حفل التخرج للمشاركة</a>
      </article>
      <article className={card}>
        <h3 className="font-black">استلام الشهادة</h3>
        <p className="mt-2">يمكن استئناف الحفل حتى استلام الشهادة مرة واحدة.</p>
      </article>
    </div>}

    {(section==="library"||section==="voice")&&<fieldset disabled={busy} className="min-w-0 space-y-3">
      <p className={card}>السعر بالدولار. أدخل صفرًا لإيقاف البيع الجديد. تبقى الفواتير القائمة بشروطها. تبدأ مدة المكتبة بعد السداد والصوت بعد تفعيلك للحساب.</p>
      {!catalog&&<p className={card}>جارٍ تحميل الإعدادات…</p>}

      {section==="library"&&<>
        <div className="grid gap-3 lg:grid-cols-2">{priceCard("library")}{priceCard("annual")}</div>
        <details className={card}>
          <summary className="min-h-11 cursor-pointer font-black">إتاحة الكتب والمواد{catalog?" · "+catalog.items.length:""}</summary>
          <div className="mt-3 space-y-3">
            <p>الخيار الافتراضي خاص. المشترك يحمّل كل ما أتحته للمكتبة. حتى القراءة فقط قد تسمح بحفظ الملف في المتصفح. بعد تغيير المحتوى أعد تأكيد الإذن.</p>
            <div className="grid gap-2 sm:grid-cols-[auto_1fr]">
              <select aria-label="نوع المادة" className={input} value={catalog?.kind||"book"} onChange={e=>void run(()=>load("",0,e.target.value))}>
                <option value="book">الكتب</option><option value="unit">المحاضرات الورقية</option><option value="guide">الأدلة</option>
              </select>
              <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); const q=String(new FormData(e.currentTarget).get("q"));void run(()=>load(q,0));}}>
                <input name="q" className={input+" flex-1"} placeholder="عنوان الكتاب أو البرنامج"/>
                <button className={button}>بحث في المواد</button>
              </form>
            </div>
            <div className="grid gap-2 lg:grid-cols-2">
              {catalog?.items.map(b=><div key={b.id} className="min-w-0 space-y-2 rounded-xl bg-slate-50 p-3">
                <b className="block break-words">{b.title}</b><span className="block text-slate-600">{b.program.titleAr}</span>
                <select aria-label={"إتاحة "+b.title} className={input+" w-full"} value={b.mode} onChange={e=>{
                  const mode=e.target.value;
                  if(mode==="private" || window.confirm("تأكيد الإذن للنسخة الحالية من «"+b.title+"»؟")) save({action:"material",kind:catalog.kind,id:b.id,mode});
                }}>
                  <option value="private">خاص بالمنصة</option><option value="read">متاح للقراءة للجميع</option>
                  <option value="download">قراءة وتحميل للجميع</option><option value="members">للمشتركين فقط</option>
                </select>
                {b.mode!=="private" && <button type="button" className={button} onClick={()=>{if(window.confirm("نشر النسخة الحالية بنفس الإذن؟")) save({action:"material",kind:catalog.kind,id:b.id,mode:b.mode});}}>تجديد الإذن</button>}
              </div>)}
            </div>
            {catalog && !catalog.items.length && <p>لا توجد مواد مطابقة.</p>}
            <div className="flex flex-wrap gap-2">
              {offset>0 && <button className={button} type="button" onClick={()=>void run(()=>load(query,offset-20))}>السابق</button>}
              {catalog?.more && <button className={button} type="button" onClick={()=>void run(()=>load(query,offset+20))}>التالي</button>}
            </div>
          </div>
        </details>
      </>}

      {section==="voice"&&<>
        <div className="grid gap-3 lg:grid-cols-2">
          {priceCard("voice")}
          <div className={card+" space-y-3"}>
            <b className="block">صلاحية حساب</b>
            <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); void run(lookup);}}>
              <input type="email" required className={input+" min-w-0 flex-1"} value={email} onChange={e=>{address(e.target.value);found(undefined);}} placeholder="البريد المسجل للحساب" />
              <button className={button}>فحص صلاحية الصوت</button>
            </form>
            {account && <div className="space-y-2 rounded-xl bg-slate-50 p-3">
              <p>{account.account.name} · <bdi>{account.account.email}</bdi></p>
              {account.voice.automatic?<p>الصوت مجاني وتلقائي لجميع حسابات الإدارة النشطة.</p>:<>
              <p>{account.voice.manual?"مفعّل يدويًا":account.voice.waiting?"مدفوع بانتظار التفعيل":account.voice.enabled?"مفعّل حتى "+new Date(account.voice.until!).toLocaleDateString("ar"):"غير مفعّل"}</p>
              {account.voice.receipt && <p>آخر فاتورة مسدّدة <bdi>{account.voice.receipt}</bdi></p>}
              <button type="button" className={button} onClick={()=>{
                const enabled=!account.voice.enabled;
                const manual=enabled && !account.voice.waiting;
                if (window.confirm((manual?"منح صوت مجاني حتى الإلغاء":enabled?"تفعيل الصوت المدفوع":"إيقاف الصوت")+" للحساب "+account.account.email+"؟"))
                  save({action:"voice",id:account.account.id,enabled,manual,receipt:account.voice.receipt},true);
              }}>{account.voice.enabled?"إيقاف الصوت":account.voice.waiting?"تفعيل الاشتراك المدفوع":"تفعيل يدوي مجاني حتى الإلغاء"}</button></> }
            </div>}
          </div>
        </div>
      </>}
    </fieldset>}
  </section>;
}
