"use client";

import AdminExtensionRequests from "../aact/AdminExtensionRequests";
import {LiveAdmin} from "./CampusPresence";
import CampusStudyHall from "./CampusStudyHall";
import CampusMetrics from "./CampusMetrics";
import {ManageHub} from "./CampusHub";
import CampusGraduationInvites from "./CampusGraduationInvites";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type {CatalogMode} from "../../lib/campus-catalog-page";

type Offer = { cents:number; days:number } | null;
type Catalog = { items:{id:string;title:string;program:{titleAr:string};mode:string}[]; more:boolean; kind:string; mode:CatalogMode; nextAfter:string|null; scanIncomplete:boolean; annual:Offer; library:Offer; voice:Offer };
type Lookup = {account:{id:string;email:string;name:string};voice:{automatic?:boolean;enabled:boolean;manual:boolean;waiting:boolean;receipt?:string;until?:number}};
type Section = "overview"|"metrics"|"privacy"|"now"|"requests"|"staff"|"announcements"|"study"|"library"|"prices"|"voice"|"graduation";
const sections:{id:Section;label:string;hint:string}[]=[
  {id:"overview",label:"نظرة عامة",hint:"أقسام المقر وبياناتها المثبتة"},
  {id:"metrics",label:"المحادثات والأداء",hint:"عدادات شهرية مجمّعة للمكاتب وتشخيص الحد المتاح"},
  {id:"privacy",label:"الخصوصية والصلاحيات",hint:"ما تظهره القياسات وما لا تحفظه"},
  {id:"now",label:"المقر الآن",hint:"الحاضرون والقاعات ببطاقات"},
  {id:"requests",label:"طلبات المراجعة",hint:"تمديد الدراسة والشكاوى والردود"},
  {id:"staff",label:"الموظفون والمكاتب",hint:"الأسماء والزي والصوت والأسئلة"},
  {id:"study",label:"قاعة المذاكرة",hint:"مراقبة الطلاب الآن"},
  {id:"announcements",label:"الإعلانات والأسئلة",hint:"إعلانات الأماكن والأسئلة المعتمدة والنشاط"},
  {id:"library",label:"المكتبة والكتب",hint:"بحث وإتاحة المواد ببطاقات قصيرة"},
  {id:"prices",label:"الأسعار والاشتراكات",hint:"أسعار المكتبة والصوت ومددها"},
  {id:"voice",label:"الصوت الحي",hint:"صلاحيات الحسابات"},
  {id:"graduation",label:"الخريجون السابقون",hint:"دعوة وحفل التخرج"},
];
const groups:{label:string;items:Section[]}[]=[
  {label:"متابعة المقر",items:["overview","now","study","requests"]},
  {label:"المكاتب والتواصل",items:["staff","announcements","voice","privacy"]},
  {label:"خدمات الأكاديمية",items:["library","prices","graduation","metrics"]},
];
const input = "min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white p-2 text-sm";
const button = "min-h-11 rounded-lg bg-teal-800 px-3 py-2 font-bold text-white disabled:opacity-50";
const card = "min-w-0 rounded-2xl border bg-white p-3 shadow-sm sm:p-4";
const path = "/api/campus/access";

export function resolveCampusAdminSection(value?: string | null): Section {
  return sections.find(item => item.id === value)?.id ?? "now";
}

export default function CampusAdmin({initialSection}:{initialSection?:string}={}) {
  const searchParams = useSearchParams();
  const requestedSection =
    initialSection ??
    searchParams?.get("section") ??
    (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("section") : null) ??
    undefined;
  const [section,setSection]=useState<Section>(()=>resolveCampusAdminSection(requestedSection));
  const lastRequested = useRef<string | undefined>(requestedSection);
  useEffect(()=>{
    if (lastRequested.current === requestedSection) return;
    lastRequested.current = requestedSection;
    setSection(resolveCampusAdminSection(requestedSection));
  },[requestedSection]);
  useEffect(()=>{
    const onAdminTab = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string; section?: string }>).detail;
      if (detail?.tab === "campus" && typeof detail.section === "string") {
        lastRequested.current = detail.section;
        setSection(resolveCampusAdminSection(detail.section));
      }
    };
    const onPopState = () => {
      if (initialSection !== undefined) return;
      const next = new URLSearchParams(window.location.search).get("section") ?? undefined;
      lastRequested.current = next;
      setSection(resolveCampusAdminSection(next));
    };
    window.addEventListener("aact-admin-tab", onAdminTab);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("aact-admin-tab", onAdminTab);
      window.removeEventListener("popstate", onPopState);
    };
  },[initialSection]);
  const [catalog, list] = useState<Catalog>();
  const [account, found] = useState<Lookup>();
  const [busy, lock] = useState(false);
  const [note, report] = useState("");
  const [query, search] = useState("");
  const [pages, setPages] = useState([""]);
  const [email, address] = useState("");
  const [visible,showMore]=useState(8);
  const modeFilter = catalog?.mode ?? "all";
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
  async function load(q:string, trail=[""], kind=catalog?.kind||"book", mode:CatalogMode=modeFilter) {
    const params = new URLSearchParams({kind,q,mode,after:trail[trail.length-1]});
    const result = await call("?"+params.toString());
    list(result); setPages(trail); search(q); showMore(8);
  }
  async function lookup() { found(await call("?email="+encodeURIComponent(email.trim()))); }
  function save(body:object, voice=false) {
    void run(async()=>{
      await call("",body);
      if (voice) await lookup(); else await load(query,pages);
      report("تم حفظ التغيير.");
    });
  }
  useEffect(()=>{
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if((section==="library"||section==="prices"||section==="voice")&&!catalog&&!busy) void run(()=>load(""));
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

    <nav aria-label="أقسام المقر الافتراضي" className="grid min-w-0 gap-2 lg:grid-cols-3">
      {groups.map(group=><div key={group.label} className="min-w-0 rounded-xl border border-teal-100 bg-white p-2">
        <h3 className="mb-1 px-1 text-xs font-bold text-teal-800">{group.label}</h3>
        <div className="grid min-w-0 grid-cols-3 gap-1 lg:grid-cols-1">
          {group.items.map(id=>{
            const item=sections.find(s=>s.id===id)!;
            return <button key={id} type="button" aria-pressed={section===id} aria-controls="campus-panel"
              onClick={()=>setSection(id)}
              className={"min-h-11 min-w-0 rounded-lg border p-1 text-xs font-bold leading-5 [overflow-wrap:anywhere] sm:text-sm "+
                (section===id?"border-teal-800 bg-teal-800 text-white":"border-transparent bg-slate-50 text-teal-950 hover:border-teal-500")}>
              {item.label}
            </button>;
          })}
        </div>
      </div>)}
    </nav>
    <div id="campus-panel" role="region" aria-label={sections.find(s=>s.id===section)?.label} className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
    <h3 className="border-r-4 border-teal-700 pr-2 text-base font-black">{sections.find(s=>s.id===section)?.label}</h3>
    <p role="status" className="font-bold">{note}</p>

    {section==="overview"&&<div className="grid gap-2 sm:grid-cols-2">
      {sections.filter(item=>item.id!=="overview").map(item=><button key={item.id} type="button" onClick={()=>setSection(item.id)} className={card+" min-h-11 text-start"}>
        <strong className="block">{item.label}</strong><span className="text-slate-600">{item.hint}</span>
      </button>)}
    </div>}
    {section==="metrics"&&<CampusMetrics/>}
    {section==="privacy"&&<section className={card+" space-y-2"}>
      <h4 className="font-black">ما يظهر في تشخيص المقر</h4>
      <p>القياسات هنا أعداد مجمّعة حسب المكتب والشهر، ولا تحتوي على نصوص الأسئلة أو الملفات أو بيانات الدخول أو مفاتيح المزوّدين.</p>
      <p>الطلبات الخاصة لها تبويب مستقل؛ تبقى صلاحية فتح الطلب أو الخدمة من الخادم. قياسات الذكاء لا تثبت أن المعاملة نُفّذت.</p>
    </section>}
    {section==="now"&&<LiveAdmin/>}
    {section==="requests"&&<><AdminExtensionRequests/><ManageHub section="requests"/></>}
    {section==="staff"&&<ManageHub section="staff"/>}
    {section==="announcements"&&<ManageHub section="announcements"/>}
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
    {section==="graduation"&&<CampusGraduationInvites/>}

    {(section==="library"||section==="prices"||section==="voice")&&<fieldset disabled={busy} className="min-w-0 space-y-3">
      <p className={card}>السعر بالدولار. أدخل صفرًا لإيقاف البيع الجديد. تبقى الفواتير القائمة بشروطها. تبدأ مدة المكتبة بعد السداد والصوت بعد تفعيلك للحساب.</p>
      {!catalog&&<p className={card}>جارٍ تحميل الإعدادات…</p>}

      {section==="library"&&<>
        <div className={card}>
          <h3 className="font-black">إتاحة الكتب والمواد{catalog?" · "+catalog.items.length+" في هذه الصفحة":""}</h3>
          <div className="mt-3 space-y-3">
            <p>الخيار الافتراضي خاص. المشترك يحمّل كل ما أتحته للمكتبة. حتى القراءة فقط قد تسمح بحفظ الملف في المتصفح. بعد تغيير المحتوى أعد تأكيد الإذن.</p>
            <div className="grid gap-2 sm:grid-cols-[auto_1fr]">
              <select aria-label="نوع المادة" className={input} value={catalog?.kind||"book"} onChange={e=>void run(()=>load(query,[""],e.target.value))}>
                <option value="book">الكتب</option><option value="unit">المحاضرات الورقية</option><option value="guide">الأدلة</option>
              </select>
              <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); const q=String(new FormData(e.currentTarget).get("q"));void run(()=>load(q));}}>
                <input name="q" className={input+" flex-1"} placeholder="عنوان الكتاب أو البرنامج"/>
                <button className={button}>بحث في المواد</button>
              </form>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="تصفية إتاحة المواد">
              {([["all","الكل"],["private","خاص بالمنصة"],["members","للمشتركين"],["read","قراءة للجميع"],["download","تحميل للجميع"]] as const).map(([value,label])=>
                <button key={value} type="button" aria-pressed={modeFilter===value} onClick={()=>void run(()=>load(query,[""],catalog?.kind,value))}
                  className={"min-h-11 rounded-full border px-3 py-2 font-bold "+(modeFilter===value?"border-teal-800 bg-teal-800 text-white":"bg-white")}>{label}</button>)}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {catalog?.items.slice(0,visible).map(b=><details key={b.id} className="min-w-0 rounded-xl bg-slate-50 p-3">
                <summary className="min-h-11 cursor-pointer"><b className="break-words">{b.title}</b>
                  <span className="mt-1 block text-xs font-bold text-teal-900">{({private:"خاص بالمنصة",members:"للمشتركين فقط",read:"قراءة للجميع",download:"قراءة وتحميل للجميع"} as Record<string,string>)[b.mode]||b.mode}</span></summary>
                <div className="mt-2 space-y-2"><span className="block text-slate-600">{b.program.titleAr}</span>
                <select aria-label={"إتاحة "+b.title} className={input+" w-full"} value={b.mode} onChange={e=>{
                  const mode=e.target.value;
                  if(mode==="private" || window.confirm("تأكيد الإذن للنسخة الحالية من «"+b.title+"»؟")) save({action:"material",kind:catalog.kind,id:b.id,mode});
                }}>
                  <option value="private">خاص بالمنصة</option><option value="read">متاح للقراءة للجميع</option>
                  <option value="download">قراءة وتحميل للجميع</option><option value="members">للمشتركين فقط</option>
                </select>
                {b.mode!=="private" && <button type="button" className={button} onClick={()=>{if(window.confirm("نشر النسخة الحالية بنفس الإذن؟")) save({action:"material",kind:catalog.kind,id:b.id,mode:b.mode});}}>تجديد الإذن</button>}
                </div>
              </details>)}
            </div>
            {catalog && !catalog.items.length && <p>{catalog.nextAfter ? "لا نتائج في الدفعة المفحوصة؛ تابع البحث في بقية المكتبة." : "لا توجد نتائج مطابقة."}</p>}
            {catalog && catalog.items.length>visible &&
              <button type="button" className={button} onClick={()=>showMore(visible+8)}>عرض المزيد من هذه الصفحة</button>}
            <div className="flex flex-wrap gap-2">
              {pages.length>1 && <button className={button} type="button" onClick={()=>void run(()=>load(query,pages.slice(0,-1)))}>السابق</button>}
              {catalog?.nextAfter && <button className={button} type="button"
                onClick={()=>void run(()=>load(query,[...pages,catalog.nextAfter!]))}>{catalog.scanIncomplete?"تابع البحث":"التالي"}</button>}
            </div>
          </div>
        </div>
      </>}

      {section==="prices"&&<div className="grid gap-3 lg:grid-cols-3">{priceCard("library")}{priceCard("annual")}{priceCard("voice")}</div>}
      {section==="voice"&&<>
        <div className="grid gap-3 lg:grid-cols-2">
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
    </div>
  </section>;
}
