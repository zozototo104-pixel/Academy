"use client";

import { useEffect, useRef, useState } from "react";
import {CampusCounter} from "./CampusCounter";
import {track} from "./CampusHub";
import { campusScopedDashboardHref } from "../../lib/campus-dashboard-scope";
import { paymentInstructions } from "../../lib/campus-procedures";
import { isSupervisorServiceHref } from "../../lib/supervisor-service-target";
import { claimCampusStudySubmissionReceipt, isCampusServiceFrameMessage } from "../../lib/campus-application-receipt";

export type Service = { href: string; label: string };

// Only the academy's approved routes may be mounted here.
export function canOpenService(href: string) {
  return isSupervisorServiceHref(href) || ["/campus/director","/verify","/contact","/login","/forgot-password","/dashboard","/campus/graduation","/campus/counter/cohorts","/directory","/agent"].includes(href)
    || /^\/campus\/work\/[a-zA-Z0-9_-]+\/assignments\?item=[a-zA-Z0-9_-]+$/.test(href)
    || /^\/campus\/counter\/cohorts\?programId=[a-zA-Z0-9_-]+$/.test(href)
    || /^\/campus\/meeting\/claimed\/[a-zA-Z0-9_-]+$/.test(href)
    || /^\/campus\/graduation\/[a-zA-Z0-9_-]+$/.test(href)
    || /^\/research\/[a-zA-Z0-9_-]+$/.test(href)
    || /^\/exam\/[a-zA-Z0-9_-]+(?:\?kind=final)?$/.test(href)
    || /^\/dashboard\/program\/[a-zA-Z0-9_-]+\?tab=supervision&campusMeeting=1$/.test(href)
    || /^\/admin\?tab=(?:grading-review|admissions|lectures|finance|certs|academic-research|thesis|attempts|supervisors)$/.test(href)
    || /^\/admin\?tab=campus(?:&section=(?:now|study|requests|staff|announcements|voice|library|prices|graduation))?$/.test(href) || href==="/admin"
    || /^\/supervisor(?:\?section=(?:students|lectures|review))?$/.test(href)
    || /^\/unit\/[a-zA-Z0-9_-]+$/.test(href)
    || /^\/campus\/lectures\/[a-zA-Z0-9_-]+(?:\?view=(?:meetings|recordings|papers))?$/.test(href)
    || /^\/dashboard\/program\/[a-zA-Z0-9_-]+(?:\?(?:tab=(?:lectures|supervision|thesis)|section=(?:schedule|books|guides|assignments|units|exams|appeals)))?$/.test(href)
    || /^\/dashboard\?tab=(?:certs|thesis|researcher|lectures|messages|supervision)$/.test(href)
    || /^\/dashboard\?tab=transcript(?:&programId=[a-zA-Z0-9_-]{1,128}(?:&enrollmentId=[a-zA-Z0-9_-]{1,128})?)?$/.test(href)
    || /^\/apply(?:\?(?:program=[^&#\s]+|tab=track))?$/.test(href)
    || /^\/dashboard\?tab=payments&plan=[a-zA-Z0-9_-]+$/.test(href)
    || /^\/dashboard\?tab=payments(?:&invoice=[^&#\s]+(?:&waiver=1)?)?$/.test(href);
}

export function ServiceFallback({ open }: { open: (service: Service) => void }) {
  return <div className="my-3 flex flex-wrap gap-2 text-sm">
    {[{ href: "/apply", label: "طلب التحاق" }, { href: "/apply?tab=track", label: "تتبّع الطلب" },
      { href: "/dashboard?tab=payments", label: "المدفوعات والمنح" }].map(service =>
      <button key={service.href} type="button" onClick={() => open(service)} className="rounded-lg bg-teal-700 p-2">{service.label}</button>)}
    <InRoomAction href="/contact" className="rounded-lg border p-2" label="تواصل مع الأكاديمية"/>
  </div>;
}

export function counterTarget(href:string) {
  if(!canOpenService(href))return null;
  const url=new URL(href,"https://campus.invalid");
  if(url.pathname==="/campus/counter/supervisor")return {title:"مكتب الإشراف · الطالب المحدد",src:href};
  if(url.pathname==="/campus/counter/cohorts")return {title:"القبول والدفعات",src:href};
  if(url.pathname==="/supervisor")return {title:"مكتب الإشراف",src:"/campus/counter/supervisor"+url.search};
  if(url.pathname==="/admin" && url.searchParams.get("tab")==="campus"){
    url.searchParams.delete("tab");
    return {title:"إدارة المقر",src:"/campus/counter/admin"+url.search};
  }
  const tab=url.searchParams.get("tab");
  if(url.pathname==="/dashboard" && (tab==="payments" || tab==="certs")){
    url.searchParams.delete("tab");
    return {title:tab==="payments"?"صندوق المالية":"شؤون الشهادات",src:"/campus/counter/"+tab+url.search};
  }
  if(url.pathname==="/apply")return {title:"مكتب القبول والتسجيل",src:href};
  return null;
}

export function serviceSource(href:string, semesterPanel=false) {
  if(!canOpenService(href))return null;
  if(href==="/dashboard?tab=researcher")return "/campus/counter/researcher";
  const thesis=/^\/dashboard\/program\/([a-zA-Z0-9_-]+)\?tab=thesis$/.exec(href);
  if(thesis)return "/campus/counter/thesis?programId="+thesis[1];
  const work=/^\/dashboard\/program\/([a-zA-Z0-9_-]+)\?section=(assignments|exams)$/.exec(href);
  // The official programme tab owns readiness and early-finish consent.
  if(semesterPanel && work?.[2]==="exams")return campusScopedDashboardHref(href);
  if(work)return "/campus/work/"+work[1]+"/"+work[2];
  const lecture=/^\/dashboard\/program\/([a-zA-Z0-9_-]+)\?tab=lectures$/.exec(href);
  if(lecture)return "/campus/lectures/"+lecture[1];
  return counterTarget(href)?.src ?? campusScopedDashboardHref(href);
}

export function InRoomAction({href,label,className,semesterPanel,onReturn,verifyOpen}:{href:string;label:string;className?:string;semesterPanel?:boolean;onReturn?:()=>void;verifyOpen?:(proceed:()=>void)=>void}){
  const [active,open]=useState(false);
  if(!canOpenService(href))return <p role="status">هذه الخدمة غير متاحة هنا حاليًا. اطلب مساعدة المكتب.</p>;
  return <>
    <a href={href} className={className} onClick={event=>{
      event.preventDefault();
      const proceed=()=>{
        if(href.startsWith("/exam/")&&!window.confirm("فتح «"+label+"»؟ فتح الشاشة لا يبدأ محاولة جديدة؛ اضغط «ابدأ الامتحان» داخلها. إذا كانت لديك محاولة جارية، يستمر وقتها ولا يتوقف بالإغلاق."))return;
        open(true);
      };
      if(verifyOpen)verifyOpen(proceed);else proceed();
    }} onAuxClick={verifyOpen?event=>event.preventDefault():undefined}>{label}</a>
    {active&&<CampusService service={{href,label}} semesterPanel={semesterPanel} close={()=>{open(false);onReturn?.()}}/>}
  </>;
}

export function CampusService({ service, close, semesterPanel }: { service: Service; close: () => void; semesterPanel?:boolean }) {
  const modal = useRef<HTMLDialogElement>(null);
  const src=serviceSource(service.href,semesterPanel);
  function leave(){
    if((semesterPanel||service.href.startsWith("/exam/")||src?.startsWith("/campus/work/"))&&
        !window.confirm("هل تأكدت من حفظ عملك؟ الإغلاق لا يوقف وقت الامتحان. ملفات الواجب غير المرسلة تحتاج إعادة اختيار."))return;
    close();
  }
  const frame=useRef<HTMLIFrameElement>(null);
  const [submitted,confirmReceipt]=useState(false);
  const receivedSubmissions=useRef(new Set<string>());
  useEffect(()=>{
    const completed=(e:MessageEvent)=>{
      if(!isCampusServiceFrameMessage(e,window.location.origin,frame.current?.contentWindow))return;
      if(service.href==="/campus/director"&&e.data==="campus:close-director"){close();return}
      if(!service.href.startsWith("/apply")||!claimCampusStudySubmissionReceipt(e.data,receivedSubmissions.current))return;
      confirmReceipt(true);
      track("admissions-officer","submitted");
    };
    window.addEventListener("message",completed);
    return ()=>window.removeEventListener("message",completed);
  },[service.href,close]);
  const [loading, setLoading] = useState(true);
  const [expanded,setExpanded] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    const timer = window.setTimeout(() => setDelayed(true), 12000);
    return () => { window.clearTimeout(timer); dialog?.close(); };
  }, []);
  if (!src) return null;
  const counter=counterTarget(service.href);
  return <dialog data-campus-window="service" data-expanded={expanded} ref={modal} dir="rtl" aria-label={service.label} onCancel={event => { event.preventDefault(); event.stopPropagation(); leave(); }}
    className="m-auto h-[96dvh] max-h-[96dvh] w-[min(98vw,1100px)] max-w-[98vw] overflow-hidden rounded-2xl bg-white p-0 text-slate-900 backdrop:bg-black/80">
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-2 bg-[#132443] px-3 py-2 text-sm text-white">
        <strong title={service.label} className="line-clamp-2 min-w-0 flex-1 break-words">{service.label}</strong>
        <button type="button" className="campus-size min-h-11 rounded-xl border border-white/30 px-3" aria-pressed={expanded}
          onClick={()=>setExpanded(v=>!v)}>{expanded?"تصغير":"تكبير"}</button>
        <button type="button" onClick={leave} aria-label="إغلاق والعودة للمقر" className="min-h-11 shrink-0 rounded-xl bg-teal-700 px-3 py-2">العودة للمقر</button>
      </header>
      {counter && <CampusCounter title={counter.title}/>}
      {service.href.startsWith("/apply?program=") && <p className="bg-amber-50 px-3 py-2 text-xs">راجع البرنامج والوثائق. إن طُلب الدخول، أكمله بحساب طالب في هذه النافذة ثم ارجع لإرسال الطلب. احفظ كود التتبّع قبل الإغلاق.</p>}
      {loading && <p role="status" className="p-3 text-sm">{delayed ? "تأخر تحميل الخدمة. تحقّق من الاتصال وأعد المحاولة." : "جارٍ فتح الخدمة الرسمية…"}</p>}
      {loading&&delayed&&!service.href.startsWith("/exam/")&&<button type="button" className="min-h-11 bg-teal-800 text-white" onClick={()=>{if(frame.current)frame.current.src=src}}>إعادة المحاولة</button>}
      {submitted&&<p role="status" className="bg-teal-100 p-2">استلمت المنصة الطلب. احتفظ برمز التتبّع وراجع الفاتورة إن ظهرت. القبول يخضع للمراجعة.</p>}
      <iframe name="academy-campus-service" ref={frame} allow={(service.href.startsWith("/campus/meeting/claimed/") || service.href.endsWith("?tab=thesis") || service.href.includes("tab=lectures") || service.href.startsWith("/campus/lectures/"))?"camera 'self'; microphone 'self'; fullscreen 'self'":undefined} src={src} title={service.label} onLoad={() => setLoading(false)} className="min-h-0 w-full flex-1 border-0" />
    </div>
  </dialog>;
}

type Config = { mode: string; methods: Parameters<typeof paymentInstructions>[0]; contact?: { phones?: string[]; whatsapps?: string[] } };

export function PaymentGuide({ contactOnly = false }: { contactOnly?: boolean }) {
  const [config, setConfig] = useState<Config | null>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    let active = true;
    fetch("/api/payments/config", { cache: "no-store", signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => { if (active) setConfig(Array.isArray(data?.methods) ? data : null); })
      .catch(() => { if (active) setConfig(null); })
      .finally(() => window.clearTimeout(timer));
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, []);
  if (config === undefined) return <p role="status">{contactOnly ? "جارٍ التحقق من وسائل التواصل…" : "جارٍ التحقق من طرق الدفع…"}</p>;
  if (contactOnly && !config?.contact?.phones?.length && !config?.contact?.whatsapps?.length)
    return <InRoomAction className="block underline" href="/contact" label="افتح وسائل التواصل الرسمية"/>;
  if (!config || (!contactOnly && !config.methods.length)) return <p className="text-amber-200">تعذّر التحقق من طرق الدفع. لا تحوّل مبلغًا قبل مراجعة الفاتورة الرسمية.</p>;
  if (!contactOnly && config.mode !== "LIVE") return <p className="text-amber-200">الدفع في وضع الاختبار. لا ترسل أموالًا حقيقية.</p>;
  const lines = contactOnly ? [] : paymentInstructions(config.methods);
  const direct = contactOnly || config.methods.some(m => m.id === "DIRECT_PAYMENT" && m.enabled && m.configured);
  return <section aria-label={contactOnly ? "التواصل الرسمي" : "الطرق المفعّلة"} className="my-3 space-y-2 rounded-lg bg-black/20 p-3">
    <b>{contactOnly ? "تواصل مع الإدارة" : lines.length ? "طرق الدفع المفعّلة الآن" : "لم تظهر وسيلة مؤكدة. راجع الإدارة قبل التحويل."}</b>
    {lines.map(line => <p key={line}>{line}</p>)}
    {direct && <div className="flex flex-wrap gap-2">
      {(["whatsapps", "phones"] as const).map(kind => config.contact?.[kind]?.map(number => {
        const digits = number.replace(/\D/g, "");
        if (!/^\d{7,15}$/.test(digits)) return null;
        const chat = kind === "whatsapps";
        return <a className="rounded-lg bg-teal-800 px-2 py-1" key={kind + number} target="_blank" rel="noopener noreferrer"
          href={chat ? "https://wa.me/" + digits : "tel:" + (number.startsWith("+") ? "+" : "") + digits}>
          {chat ? "واتساب الإدارة" : "اتصال بالإدارة"} <bdi dir="ltr">{number}</bdi>
        </a>;
      }))}
    </div>}
  </section>;
}
