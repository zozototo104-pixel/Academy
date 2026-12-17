"use client";

import { useEffect, useRef, useState } from "react";
import { services } from "./campus-services";
import { pathForView } from "../../lib/app-routes";
import { directory } from "./campus-data";
import CampusVoice from "./CampusVoice";

export type Program = { id: string; title: string; supervisor?: string | null; applicantOnly?: boolean };
type Card = { desk: string; title: string; detail: string; href: string; label: string; programId?: string; startsAt?: string; endsAt?: string };
export type VisitData = { name: string | null; programs: Program[]; cards: Card[]; grantStatus?: "verified" | "unverified" };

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

type Reply = { source?: "ai" | "records"; answer: string; desk: string; intent?: string; researcher?: boolean; actions?: { label: string; href: string }[] };

function answerActions(reply: Reply, program?: Program) {
  const actions = new Map<string, string>();
  for (const { href, label } of reply.actions ?? []) {
    if (/^\/(?:apply|dashboard)(?:[/?]|$)/.test(href)) actions.set(href, label);
  }
  const intent = reply.intent ?? "unknown";
  const fallback = Object.hasOwn(services, intent) ? services[intent] : [];
  for (const [label, href] of fallback) {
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
  desk: string; data: VisitData; program?: Program; initialQuestion?: string; questions?: string[];
  move: (id: string, walk: boolean, question?: string) => void; canWalk: boolean;
};
export function CampusDesk({ desk, data, program, initialQuestion = "", questions = [], move, canWalk }: Props) {
  const [question, setQuestion] = useState(initialQuestion);
  const [submitted, setSubmitted] = useState("");
  const [reply, setReply] = useState<Reply>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const current = request.current;
    request.current = null;
    current?.abort();
  }, []);
  const ask = async (text: string) => {
    const asked = text.trim();
    if (!asked || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setQuestion(asked);
    setSubmitted(asked);
    setReply(undefined);
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch("/api/campus/talk", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desk, question: asked, programId: program?.id, previous: reply ? submitted : undefined }), signal: controller.signal,
      });
      const result = await res.json();
      if (request.current !== controller) return;
      if (res.ok && typeof result?.answer === "string") { setReply(result); setQuestion(""); }
      else setReply({ desk, answer: typeof result?.error === "string" ? result.error : "تعذّر التحقق من بيانات الأكاديمية الآن. جرّب مرة ثانية." });
    } catch {
      if (request.current === controller) setReply({ desk, answer: "تعذّر التحقق من بيانات الأكاديمية الآن. جرّب مرة ثانية." });
    } finally {
      window.clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  };
  const destination = reply?.desk === "exams-appeals" ? "faculty-exams" : reply?.desk;
  const target = directory.find(p => p.id === destination && p.id !== desk);
  const cards = data.cards.filter(c => {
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
    <p className="mb-2 text-xs text-sky-100">قد يستعين المكتب بذكاء المنصة لشرح سؤالك والسؤال السابق. لا تكتب كلمات مرور أو بيانات شخصية.</p>
    <form className="mb-2 flex gap-2" onSubmit={e => { e.preventDefault(); void ask(question); }}>
      <input value={question} onChange={e => setQuestion(e.target.value)} disabled={pending} maxLength={500}
        className="min-w-0 flex-1 rounded-xl border border-white/30 bg-white/10 px-3 py-2 text-base" autoComplete="off"
        aria-label="سؤال للدليل" placeholder={reply ? "تابع بسؤال آخر…" : "اكتب سؤالك للموظف…"} />
      <button disabled={!question.trim() || pending} className="rounded-xl bg-teal-700 px-4 disabled:opacity-50">{pending ? "لحظة…" : "اسأل"}</button>
    </form>
    {questions.length > 0 && <div aria-label="أسئلة مقترحة" className="mb-2 flex flex-wrap gap-2">
      {questions.map(text => <button key={text} type="button" disabled={pending}
        className="rounded-full bg-[#1b2c4d] px-3 py-2 text-sm hover:bg-[#24365c] disabled:opacity-50"
        onClick={() => { void ask(text); }}>{text}</button>)}
    </div>}
    {data.name && <CampusVoice disabled={pending} onText={s => setQuestion(s.slice(0,500))} answer={reply?.answer ?? ""} />}
    {reply && <div aria-live="polite" className="my-2 whitespace-pre-line rounded-xl bg-sky-900/50 p-3 text-sm leading-6">
      <div className="mb-2 text-xs text-sky-100">{submitted}</div>
      {reply.source && <div className="mb-1 text-xs text-amber-200">{reply.source === "ai" ? "بمساعدة ذكاء المنصة" : "من دليل المقر والبيانات المتاحة"}</div>}
      {reply.answer}
      <div className="mt-2 flex flex-wrap gap-2">
        {answerActions(reply, program).map(([href, label]) =>
          <a key={href} href={href} target="_blank" rel="noopener noreferrer"
            className="rounded-lg bg-teal-800 px-3 py-2">{label} ↗</a>)}
      </div>
      {target && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => move(target.id,false,submitted)}>زيارة {target.role}</button>
        {canWalk && <button type="button" className="p-2 text-amber-200" onClick={() => move(target.id,true,submitted)}>أرشدني مشيًا</button>}
      </div>}
    </div>}
    {desk === "advisor" && program?.supervisor && !program.applicantOnly && program.supervisor !== "المشرف الأكاديمي الذكي" &&
      <MessageDraft key={"meeting-" + program.id} program={program} office="الإشراف" question={submitted} meeting />}
    {data.name && (reply || desk === "administration" || desk === "support") &&
      <MessageDraft key={"admin-" + (program?.id ?? "")} program={program} meeting={false}
        office={directory.find(p => p.id === (destination ?? desk))?.role ?? "الاستقبال"} question={submitted} />}
    {grantNotice && <p role="status" className="my-2 text-sm text-amber-100">{grantNotice}</p>}
    {cards.length > 0 && <details open={desk !== "reception" && cards.length <= 5} className="my-3 text-sm">
      <summary className="cursor-pointer text-sky-100">{desk === "reception" ? "متابعة ملفي" : "الخدمات المتاحة"} ({cards.length})</summary>
      {cards.map((c, i) => <div key={i} className="my-2 rounded-xl border border-white/15 p-3">
        <b>{c.title}</b><p className="my-1 text-white/80">{c.detail}</p>
        {c.desk === "lecturer" && c.startsAt && c.endsAt && <LectureTime card={c} />}
        <a href={c.href} target="_blank" rel="noopener noreferrer" className="inline-block rounded-lg bg-teal-700 px-3 py-2">{c.label} ↗</a>
        {desk === "reception" && <button type="button" className="p-2 text-amber-200" onClick={() => move(c.desk === "exams-appeals" ? "faculty-exams" : c.desk,false)}>زيارة المكتب</button>}
      </div>)}
    </details>}
  </>;
}
