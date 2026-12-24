"use client";

import { useEffect, useRef, useState } from "react";
import { canOpenService, PaymentGuide, ServiceFallback, type Service } from "./CampusService";
import { services, visits } from "./campus-services";
import { pathForView } from "../../lib/app-routes";
import { directory, halls } from "./campus-data";
import type { Shelf } from "./CampusLibrary";
import { AcademicAnswer } from "./CampusAcademic";
import { CampusPass } from "./CampusPass";
import {Review} from "./CampusHub";
import type {Profile} from "../../lib/campus-hub";
import CampusCall from "./CampusCall";

export type Program = { studyMode?:string; id: string; title: string; supervisor?: string | null; applicantOnly?: boolean };
type Card = { sessionId?:string; desk: string; title: string; detail: string; href: string; label: string; programId?: string; startsAt?: string; endsAt?: string };
export type VisitData = { admin?: boolean; name: string | null; programs: Program[]; cards: Card[]; grantStatus?: "verified" | "unverified" };

export function useVisitData(onClear?: () => void) {
  const [data, setData] = useState<VisitData | null>();
  const [version, update] = useState(0);
  useEffect(() => {
    let controller: AbortController | undefined;
    const clear = () => {
      controller?.abort();
      onClear?.();
      setData(undefined);
    };
    const refresh = async () => {
      clear();
      if (document.hidden) return;
      const request = new AbortController();
      controller = request;
      try {
        const response = await fetch("/api/campus/context", { cache: "no-store", signal: request.signal });
        if (!response.ok) throw new Error();
        const next = await response.json();
        if (!Array.isArray(next?.cards) || !Array.isArray(next?.programs)) throw new Error();
        if (!request.signal.aborted) setData(next);
      } catch {
        if (!request.signal.aborted) setData(null);
      }
    };
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", refresh);
    return () => {
      controller?.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", refresh);
    };
  }, [version, onClear]);
  return { data, retry: () => update(n => n + 1) };
}

export function lectureTiming(start?: string, end?: string, now = Date.now()) {
  const from = Date.parse(start ?? "");
  const to = Date.parse(end ?? "");
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  if (now >= to) return "انتهى الموعد المجدول";
  if (now >= from) return "حان الموعد، افتح المحاضرات للتحقق من إتاحة الدخول";
  const minutes = Math.ceil((from - now) / 60000);
  if (minutes > 1440) return null;
  return "باقٍ على الموعد " + (minutes >= 60 ? Math.floor(minutes / 60) + " س و" : "") + minutes % 60 + " د";
}

function LectureTime({ card }: { card: Card }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);
  const label = lectureTiming(card.startsAt, card.endsAt, now);
  return label ? <p className="mb-2 text-teal-200">{label}</p> : null;
}

// Keep the text only in this mounted conversation. Recipient selection,
// authorization and the actual send belong to the existing student channel.
function MessageDraft({ program, office, question, meeting }: {
  program?: Program; office: string; question: string; meeting: boolean;
}) {
  const [text, edit] = useState<string | null>(null);
  const [notice, inform] = useState("");
  const subject = meeting ? "أرغب في تحديد موعد لقاء إشرافي." : "أرجو متابعة طلبي لدى " + office + ".";
  const draft = text ?? [subject, program?.title, question].filter(Boolean).join("\n");
  const href = pathForView("dashboard", meeting ? { programId: program?.id, tab: "supervision" } : { tab: "messages" }) + (meeting ? "&campusMeeting=1" : "");
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      inform("نُسخت المسودة. الصقها في المحادثة بعد مراجعة المستلم.");
    } catch {
      inform("حدّد نص المسودة وانسخه يدويًا.");
    }
  }
  const label = meeting ? "طلب لقاء مع المشرف" : "تصعيد للإدارة";
  return <details className="my-3 rounded-xl border border-amber-200/30 p-3 text-sm">
    <summary className="cursor-pointer text-amber-100">{label}</summary>
    <p className="mt-2">راجع المسودة واحذف أي معلومات حساسة. لن تُرسل إلا من صفحة المراسلة.</p>
    <textarea value={draft} onChange={e => { edit(e.target.value); inform(""); }} maxLength={1500}
      aria-label={"مسودة " + label} rows={4} className="my-2 w-full rounded-lg bg-white/10 p-2 text-base" />
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={!draft.trim()} onClick={copy} className="rounded-lg border px-3 py-2">نسخ المسودة</button>
      <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-lg bg-teal-700 px-3 py-2">
        {meeting ? "فتح الإشراف" : "فتح رسائل الإدارة"} ↗
      </a>
    </div>
    <p role="status">{notice}</p>
  </details>;
}

type Reply = { hallId?:string; source?: "ai" | "records"; answer: string; desk: string; intent?: string; researcher?: boolean; actions?: { label: string; href: string }[] };

function answerActions(reply: Reply, program?: Program) {
  const actions = new Map<string, string>();
  for (const { href, label } of reply.actions ?? []) {
    if (href === "/admin" || href === "/campus/graduation" || /^\/(?:apply|dashboard)(?:[/?]|$)/.test(href)) actions.set(href, label);
  }
  const intent = reply.intent ?? "unknown";
  const fallback = Object.hasOwn(services, intent) ? services[intent] : [];
  for (const [label, href] of fallback) {
    if (intent === "scholarship" && href === "/apply" && !reply.actions?.length) continue;
    if (intent === "research" && (href.includes("tab=researcher") !== (reply.researcher === true))) continue;
    if (reply.actions?.length && (href === "/apply" || (href === "/dashboard?tab=payments" && intent === "pay"))) continue;
    if (program?.applicantOnly && href.startsWith("/dashboard") && !href.includes("tab=payments")) {
      actions.set(pathForView("apply", { tab: "track" }), "تتبّع طلبك");
      continue;
    }
    const link = program && /^\/dashboard(?:\?|$)/.test(href) && !href.includes("tab=payments") && !href.includes("tab=researcher")
      ? pathForView("dashboard", { programId: program.id }) + href.slice("/dashboard".length)
      : href;
    if (!actions.has(link)) actions.set(link, label);
  }
  return Array.from(actions);
}

type Props = {
  profile?:Profile;
  interest?:string;prior?:string;remember?:(topic:string)=>void;onInterest?:(id:string)=>void;
  desk: string; data: VisitData; program?: Program; initialQuestion?: string; questions?: string[];
  openHall?: (hall:typeof halls[number],walk:boolean) => void;
  openLibrary?: (shelf: Shelf) => void;
  openService?: (service: Service) => void;
  move: (id: string, walk: boolean, question?: string) => void; canWalk: boolean;
};
export function CampusDesk({ profile,interest,prior,remember,onInterest,desk, data, program, initialQuestion = "", questions = [], openHall, openService, openLibrary, move, canWalk }: Props) {
  const [filter, setFilter] = useState("");
  const offers = data.cards.filter(card => card.label === "فتح طلب الالتحاق" && card.href.startsWith("/apply?program="));
  const normalize = (value: string) => value.replace(/[أإآ]/g, "ا").replace(/[ً-ْـ]/g, "").toLowerCase().trim();
  const choices = offers.filter(card => normalize(card.title).includes(normalize(filter)));

  const action = (href: string, label: string) => {
    const inline = openService && canOpenService(href);
    return <a key={href} href={href} target="_blank" rel="noopener noreferrer"
      onClick={event => {
        if (inline && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          openService({ href, label });
        }
      }} className="inline-block rounded-lg bg-teal-700 px-3 py-2">{label}{inline ? "" : " ↗"}</a>;
  };
  const [question, setQuestion] = useState(initialQuestion);
  const [submitted, setSubmitted] = useState("");
  const [reply, setReply] = useState<Reply>();
  const [turns, setTurns] = useState<{ role: "user" | "model"; text: string }[]>([]);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const current = request.current;
    request.current = null;
    current?.abort();
  }, []);
  const ask = async (text: string, voice = false) => {
    const asked = text.trim();
    if (!asked || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setQuestion(asked);
    setSubmitted(asked);
    setFilter("");
    setReply(undefined);
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch("/api/campus/talk", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desk, voice, question: asked, programId: program?.id, history: turns.slice(-20) }), signal: controller.signal,
      });
      const result = await res.json();
      if (request.current !== controller) return;
      if (res.ok && typeof result?.answer === "string") {
        setReply(result);
        setTurns(current => [...current, { role: "user" as const, text: asked }, { role: "model" as const, text: String(result.answer) }].slice(-20));
        setQuestion("");
        const matches = offers.filter(card => normalize(asked).includes(normalize(card.title)));
        if(!matches.length && result.intent==="register" && interest && /عليه|فيه|لهذا البرنامج|بهذا البرنامج/.test(asked)){
          matches.push(...offers.filter(c=>c.title===interest));
        }
        const selected=matches.length===1?matches[0]:undefined;
        if(selected?.programId) onInterest?.(selected.programId);
        remember?.(visits.find(v=>v.id===result.intent)?.label || directory.find(p=>p.id===(result.desk||desk))?.role || "");
        if (!voice && result.intent === "register" && matches.length === 1 &&
            /^(?:بدي|اريد|سجلني|قدملي|قدم لي|افتح لي)/.test(normalize(asked)) &&
            /التحاق|اسجل|سجلني|اقدم|قدملي|قدم لي|طلب تسجيل/.test(normalize(asked)) &&
            result.actions?.some((item: Service) => item.href === matches[0].href)) {
          openService?.({ href: matches[0].href, label: "طلب التحاق · " + matches[0].title });
        }
        return String(result.answer);
      }
      else setReply({ desk, intent: desk === "advisor" ? "contact" : desk === "lecturer" ? "lecture" : undefined,
        answer: typeof result?.error === "string" ? result.error : "تعذّر التحقق من بيانات الأكاديمية الآن. جرّب مرة ثانية." });
    } catch {
      if (request.current === controller) setReply({ desk, intent: desk === "advisor" ? "contact" : desk === "lecturer" ? "lecture" : undefined,
        answer: "تعذّر التحقق من بيانات الأكاديمية الآن. جرّب مرة ثانية." });
    } finally {
      window.clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  };
  const academicProgram = program ?? (data.programs.length === 1 ? data.programs[0] : undefined);
  const hall = halls.find(h=>h.id===reply?.hallId);
  const destination = reply?.desk === "exams-appeals" ? "faculty-exams" : reply?.desk;
  const target = directory.find(p => p.id === destination && p.id !== desk);
  const cards = data.cards.filter(c => {
    if (c.label === "منحة ممتلئة") return false;
    if (program && c.programId && c.programId !== program.id &&
        (c.desk === "finance-scholarships" || !c.href.startsWith("/apply?program="))) return false;
    if (desk === "reception") return !!data.name && c.label !== "مراجعة المنحة" && !c.href.startsWith("/apply?program=");
    return c.desk === desk || (desk === "faculty-exams" && c.desk === "exams-appeals");
  });
  const grantNotice = desk === "finance-scholarships"
    ? data.grantStatus === "verified"
      ? cards.some(card => card.label === "مراجعة المنحة") ? null : program
        ? "لا تظهر منح متاحة لبرنامج «" + program.title + "» حاليًا."
        : "لا تظهر منح عامة متاحة حاليًا."
      : data.grantStatus === "unverified" ? "تعذّر التحقق من كل المنح الآن. القائمة الظاهرة قد لا تكون كاملة." : null
    : null;
  return <>
    <p className="mb-2 text-xs text-sky-100">الموظف يقرأ بيانات حسابك في المنصة ليرد عليك منها. لا تكتب كلمات مرور أو أكواد إعفاء.</p>
    {data.admin&&openHall&&<div className="mb-3 flex flex-wrap gap-2">
      <strong>متابعة الإدارة · {data.name}</strong>
      {halls.filter(h=>h.id==="study-hall"||h.id==="lecture-hall").map(h=>
        <button type="button" key={h.id} className="rounded-lg bg-teal-700 p-2" onClick={()=>openHall(h,false)}>متابعة {h.role}</button>)}
    </div>}
    <form className="mb-2 flex gap-2" onSubmit={e => { e.preventDefault(); void ask(question); }}>
      <input value={question} onChange={e => setQuestion(e.target.value)} disabled={pending} maxLength={2000}
        className="min-w-0 flex-1 rounded-xl border border-white/30 bg-white/10 px-3 py-2 text-base" autoComplete="off"
        aria-label="سؤال للدليل" placeholder={reply ? "تابع بسؤال آخر…" : "اكتب سؤالك للموظف…"} />
      <button disabled={!question.trim() || pending} className="rounded-xl bg-teal-700 px-4 disabled:opacity-50">{pending ? "لحظة…" : "اسأل"}</button>
    </form>
    {questions.length > 0 && <div aria-label="أسئلة مقترحة" className="mb-2 flex flex-wrap gap-2">
      {(desk === "exams-appeals" || desk === "faculty-exams" ? ["كيف أقدّم امتحان الفصل؟", "كيف أرفع نتيجتي للاعتماد؟", "فاتني موعد الاختبار، كيف أعيده؟", ...questions] : questions).map(text => <button key={text} type="button" disabled={pending}
        className="rounded-full bg-[#1b2c4d] px-3 py-2 text-sm hover:bg-[#24365c] disabled:opacity-50"
        onClick={() => { void ask(text); }}>{text}</button>)}
    </div>}
    {profile?.faq.map(({q},i)=><button key={i} className="m-1 rounded-lg bg-teal-800 p-2 text-sm" disabled={pending} onClick={()=>void ask(q)}>{q}</button>)}
    {data.name && <CampusPass plan="voice" disabledOffice={profile?.voice===false}><CampusCall pitch={profile?.pitch} ask={text=>ask(text,true)} disabled={pending} /></CampusPass>}
    {reply && <div aria-live="polite" className="my-2 whitespace-pre-line rounded-xl bg-sky-900/50 p-3 text-sm leading-6">
      <div className="mb-2 text-xs text-sky-100">{submitted}</div>
      {reply.source && <div className="mb-1 text-xs text-amber-200">{reply.source === "ai" ? "بمساعدة ذكاء المنصة" : "من دليل المقر والبيانات المتاحة"}</div>}
      {reply.answer}
      {hall && openHall && <div className="my-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={()=>openHall(hall,false)}>فتح {hall.role}</button>
        {canWalk && <button type="button" className="rounded-lg bg-white/10 p-2" onClick={()=>openHall(hall,true)}>دلّني مشيًا إلى {hall.role}</button>}
      </div>}
      <Review desk={desk} intent={reply.intent} rate key={submitted}/>
      {openLibrary && (["research","lesson","progress","library"].includes(reply.intent ?? "") || /كتب|كتاب|مكتبة|أبحاث|بحوث/.test(submitted)) &&
        <div className="my-2 flex flex-wrap gap-2">
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("book")}>كتب المكتبة العامة</button>
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("unit")}>شروح الوحدات</button>
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("research")}>الأبحاث العلمية</button>
        </div>}
      {data.name && academicProgram && !academicProgram.applicantOnly && !reply.answer.includes("اختر البرنامج المقصود") &&
        ["progress", "semester-two", "appeal", "attempts", "renew"].includes(reply.intent ?? "") &&
        <AcademicAnswer key={academicProgram.id + submitted} programId={academicProgram.id} question={submitted}
          exams={["appeal", "attempts", "renew"].includes(reply.intent ?? "")} />}
      {reply.intent === "escalate" && <PaymentGuide contactOnly />}
      {!reply.source && openService && <ServiceFallback open={openService} />}
      {(reply.intent === "pay" || (reply.intent === "scholarship" && /أدفع|ادفع|أسدد|اسدد|الدفع/.test(submitted))) && <PaymentGuide />}
      <div className="mt-2 flex flex-wrap gap-2">
        {answerActions(reply, program).map(([href, label]) => action(href, label))}
      </div>
      {reply.intent === "register" && offers.length > 0 && <div className="my-3 rounded-xl bg-black/20 p-3">
        <label className="block font-bold">تقديم الطلب من المكتب
          <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="ابحث باسم البرنامج أو التخصص"
            className="my-2 block w-full rounded-lg border border-white/30 bg-white/10 p-2 text-base" />
        </label>
        <div className="max-h-48 space-y-2 overflow-y-auto">
          {choices.map(card => <div key={card.href}>{action(card.href, "تقديم · " + card.title)}</div>)}
          {!choices.length && <p>لم أجد برنامجًا بهذا الاسم ضمن البرامج المفتوحة. جرّب جزءًا من الاسم.</p>}
        </div>
      </div>}
      {target && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => move(target.id,false,submitted)}>زيارة {target.role}</button>
        {canWalk && <button type="button" className="p-2 text-amber-200" onClick={() => move(target.id,true,submitted)}>أرشدني مشيًا</button>}
      </div>}
    </div>}
    {desk === "advisor" && program?.supervisor && !program.applicantOnly && program.supervisor !== "المشرف الأكاديمي الذكي" &&
      <MessageDraft key={"meeting-" + program.id} program={program} office="الإشراف" question={submitted} meeting />}
    {!data.admin && data.name && (reply || desk === "administration" || desk === "support") &&
      <MessageDraft key={"admin-" + (program?.id ?? "")} program={program} meeting={false}
        office={directory.find(p => p.id === (destination ?? desk))?.role ?? "الاستقبال"} question={submitted} />}
    {grantNotice && <p role="status" className="my-2 text-sm text-amber-100">{grantNotice}</p>}
    {cards.length > 0 && <details open={desk !== "reception" && cards.length <= 5} className="my-3 text-sm">
      <summary className="cursor-pointer text-sky-100">{desk === "reception" ? "متابعة ملفي" : "الخدمات المتاحة"} ({cards.length})</summary>
      {cards.map((c, i) => <div key={i} className="my-2 rounded-xl border border-white/15 p-3">
        <b>{c.title}</b><p className="my-1 text-white/80">{c.detail}</p>
        {c.desk === "lecturer" && c.startsAt && c.endsAt && <LectureTime card={c} />}
        {action(c.href, c.label)}
        {desk === "reception" && <button type="button" className="p-2 text-amber-200" onClick={() => move(c.desk === "exams-appeals" ? "faculty-exams" : c.desk,false)}>زيارة المكتب</button>}
      </div>)}
    </details>}
  </>;
}
