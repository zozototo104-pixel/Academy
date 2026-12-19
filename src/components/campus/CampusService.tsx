"use client";

import { useEffect, useRef, useState } from "react";
import {track} from "./CampusHub";
import { paymentInstructions } from "../../lib/campus-procedures";

export type Service = { href: string; label: string };

// Only the academy's approved routes may be mounted here.
export function canOpenService(href: string) {
  return /^\/dashboard\/program\/[a-zA-Z0-9_-]+(?:\?(?:tab=(?:lectures|supervision|thesis)|section=(?:schedule|books|guides|assignments|units|exams|appeals)))?$/.test(href)
    || /^\/dashboard\?tab=(?:certs|thesis|lectures|messages)$/.test(href)
    || /^\/apply(?:\?(?:program=[^&#\s]+|tab=track))?$/.test(href)
    || /^\/dashboard\?tab=payments(?:&invoice=[^&#\s]+(?:&waiver=1)?)?$/.test(href);
}

export function ServiceFallback({ open }: { open: (service: Service) => void }) {
  return <div className="my-3 flex flex-wrap gap-2 text-sm">
    {[{ href: "/apply", label: "طلب التحاق" }, { href: "/apply?tab=track", label: "تتبّع الطلب" },
      { href: "/dashboard?tab=payments", label: "المدفوعات والمنح" }].map(service =>
      <button key={service.href} type="button" onClick={() => open(service)} className="rounded-lg bg-teal-700 p-2">{service.label}</button>)}
    <a href="/contact" target="_blank" rel="noopener noreferrer" className="rounded-lg border p-2">تواصل مع الأكاديمية ↗</a>
  </div>;
}

export function CampusService({ service, close }: { service: Service; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const frame=useRef<HTMLIFrameElement>(null);
  const [submitted,confirmReceipt]=useState(false);
  useEffect(()=>{
    const completed=(e:MessageEvent)=>{
      if(e.origin!==window.location.origin||e.source!==frame.current?.contentWindow||e.data!=="campus:application-finalized"||!service.href.startsWith("/apply"))return;
      confirmReceipt(true);
      track("admissions-officer","submitted");
    };
    window.addEventListener("message",completed);
    return ()=>window.removeEventListener("message",completed);
  },[service.href]);
  const [loading, setLoading] = useState(true);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    const timer = window.setTimeout(() => setDelayed(true), 12000);
    return () => { window.clearTimeout(timer); dialog?.close(); };
  }, []);
  if (!canOpenService(service.href)) return null;
  return <dialog ref={modal} dir="rtl" aria-label={service.label} onCancel={event => { event.preventDefault(); close(); }}
    className="m-auto h-[96dvh] max-h-[96dvh] w-[min(98vw,1100px)] max-w-[98vw] overflow-hidden rounded-2xl bg-white p-0 text-slate-900 backdrop:bg-black/80">
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 bg-[#132443] p-3 text-sm text-white">
        <strong className="min-w-0 flex-1 break-words">{service.label}</strong>
        <a href={service.href} target="_blank" rel="noopener noreferrer" className="p-2 underline">فتح بصفحة مستقلة ↗</a>
        <button type="button" onClick={close} className="rounded-lg bg-teal-700 px-3 py-2">إغلاق والعودة للمكتب</button>
      </header>
      {service.href.startsWith("/apply?program=") && <p className="bg-amber-50 px-3 py-2 text-xs">راجع البرنامج والوثائق. إن طُلب الدخول، أكمله بحساب طالب في هذه النافذة ثم ارجع لإرسال الطلب. احفظ كود التتبّع قبل الإغلاق.</p>}
      {loading && <p role="status" className="p-3 text-sm">{delayed ? "تأخر تحميل الخدمة. يمكنك فتحها بصفحة مستقلة." : "جارٍ فتح الخدمة الرسمية…"}</p>}
      {submitted&&<p role="status" className="bg-teal-100 p-2">استلمت المنصة الطلب. احتفظ برمز التتبّع وراجع الفاتورة إن ظهرت. القبول يخضع للمراجعة.</p>}
      <iframe name="academy-campus-service" ref={frame} allow={service.href.includes("tab=lectures")?"camera 'self'; microphone 'self'; fullscreen 'self'":undefined} src={service.href} title={service.label} onLoad={() => setLoading(false)} className="min-h-0 w-full flex-1 border-0" />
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
    return <a className="block underline" href="/contact" target="_blank" rel="noopener noreferrer">افتح وسائل التواصل الرسمية ↗</a>;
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
