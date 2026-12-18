"use client";

import {LiveAdmin} from "./CampusPresence";
import CampusStudyHall from "./CampusStudyHall";
import {ManageHub} from "./CampusHub";
import { useState } from "react";

type Offer = { cents:number; days:number } | null;
type Catalog = { items:{id:string;title:string;program:{titleAr:string};mode:string}[]; more:boolean; kind:string; annual:Offer; library:Offer; voice:Offer };
type Lookup = {account:{id:string;email:string;name:string};voice:{automatic?:boolean;enabled:boolean;manual:boolean;waiting:boolean;receipt?:string;until?:number}};
const input = "min-w-0 rounded-lg border border-slate-300 bg-white p-2 text-sm";
const button = "rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-50";
const path = "/api/campus/access";

export default function CampusAdmin() {
  const [expanded,expand]=useState(false);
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
  return <details className="mb-4 rounded-2xl border border-teal-200 bg-teal-50 p-4 text-sm text-slate-900"
    onToggle={e=>{expand(e.currentTarget.open);if(e.currentTarget.open && !catalog && !busy) void run(()=>load("",0));}}>
    <summary className="cursor-pointer font-black">المقر · قاعة المذاكرة وإتاحة الكتب واشتراكات المكتبة والصوت الحي</summary>
    {expanded&&<LiveAdmin/>}
    {expanded&&<>
      <CampusStudyHall/>
      <div className="rounded-lg border p-3">
        <b>دعوة الخريجين السابقين</b>
        <p>يُفتح الحفل بحساب صاحب الشهادة السارية. يمكن استئنافه حتى استلام الشهادة مرة واحدة.</p>
        <a className="underline" href="/campus/graduation">رابط حفل التخرج للمشاركة</a>
      </div>
    </>}
    <ManageHub/>
    <p role="status" className="my-2 font-bold">{note}</p>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <p>السعر بالدولار. أدخل صفرًا لإيقاف البيع الجديد. تبقى الفواتير القائمة بشروطها. تبدأ مدة المكتبة بعد السداد والصوت بعد تفعيلك للحساب.</p>
      {catalog && (["library","annual","voice"] as const).map(plan=><form key={plan+JSON.stringify(catalog[plan])} className="flex flex-wrap items-center gap-2" onSubmit={e=>{
        e.preventDefault(); const f = new FormData(e.currentTarget);
        save({action:"price",plan:plan==="annual"?"library":plan,annual:plan==="annual",cents:Math.round(Number(f.get("usd"))*100),days:Number(f.get("days"))});
      }}>
        <b>{plan==="voice"?"الصوت الحي":plan==="annual"?"المكتبة السنوية":"المكتبة · شهري أو مخصص"}</b>
        <label>السعر $ <input name="usd" type="number" className={input+" w-28"} min="0" step="0.01" max="100000" required defaultValue={(catalog[plan]?.cents??0)/100}/></label>
        <label>أيام الاشتراك <input name="days" className={input+" w-20"} type="number" required min="1" max="366" readOnly={plan==="annual"} defaultValue={plan==="annual"?365:catalog[plan]?.days??30}/></label>
        <button className={button}>حفظ العرض</button>
      </form>)}
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); void run(lookup);}}>
        <input type="email" required className={input} value={email} onChange={e=>{address(e.target.value);found(undefined);}} placeholder="البريد المسجل للحساب" />
        <button className={button}>فحص صلاحية الصوت</button>
      </form>
      {account && <div className="space-y-2 rounded-xl bg-white p-3">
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
      <p>الخيار الافتراضي خاص. المشترك يحمّل كل ما أتحته للمكتبة. حتى القراءة فقط قد تسمح بحفظ الملف في المتصفح. بعد تغيير المحتوى أعد تأكيد الإذن.</p>
      <select className={input} value={catalog?.kind||"book"} onChange={e=>void run(()=>load("",0,e.target.value))}><option value="book">الكتب</option><option value="unit">المحاضرات الورقية</option><option value="guide">الأدلة</option></select>
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); const q=String(new FormData(e.currentTarget).get("q"));void run(()=>load(q,0));}}>
        <input name="q" className={input} placeholder="عنوان الكتاب أو البرنامج"/><button className={button}>بحث في المواد</button>
      </form>
      {catalog?.items.map(b=><label key={b.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-3">
        <span>{b.title} · {b.program.titleAr}</span>
        <select className={input} value={b.mode} onChange={e=>{
          const mode=e.target.value;
          if(mode==="private" || window.confirm("تأكيد الإذن للنسخة الحالية من «"+b.title+"»؟")) save({action:"material",kind:catalog.kind,id:b.id,mode});
        }}><option value="private">خاص بالمنصة</option><option value="read">متاح للقراءة للجميع</option><option value="download">قراءة وتحميل للجميع</option><option value="members">للمشتركين فقط</option></select>
        {b.mode!=="private" && <button type="button" className={button} onClick={()=>{if(window.confirm("نشر النسخة الحالية بنفس الإذن؟")) save({action:"material",kind:catalog.kind,id:b.id,mode:b.mode});}}>تجديد الإذن</button>}
      </label>)}
      {catalog && !catalog.items.length && <p>لا توجد مواد مطابقة.</p>}
      {offset>0 && <button className={button} type="button" onClick={()=>void run(()=>load(query,offset-20))}>السابق</button>}
      {catalog?.more && <button className={button} type="button" onClick={()=>void run(()=>load(query,offset+20))}>التالي</button>}
    </fieldset>
  </details>;
}
