"use client";

import { useEffect, useRef, useState } from "react";
import { services } from "./campus-services";
import { pathForView } from "../../lib/app-routes";
import { directory } from "./campus-data";
import CampusVoice from "./CampusVoice";

export type Program = { id: string; title: string; supervisor?: string | null; applicantOnly?: boolean; admissionId?: string };
type Card = { desk: string; title: string; detail: string; href: string; label: string; programId?: string };
export type VisitData = { name: string | null; programs: Program[]; cards: Card[] };

export function useVisitData() {
  const [data, setData] = useState<VisitData | null>();
  const [version, update] = useState(0);
  useEffect(() => {
    let controller: AbortController | undefined;
    const clear = () => {
      controller?.abort();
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
  }, [version]);
  return { data, retry: () => update(n => n + 1) };
}

function MessageSupervisor({ program }: { program: Program }) {
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "unknown">("idle");
  const lock = useRef(false);
  async function send() {
    if (lock.current || !draft.trim() || !program.admissionId) return;
    lock.current = true;
    setStatus("sending");
    try {
      const result = await fetch("/api/supervisor/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ admissionId: program.admissionId, scope: "SUPERVISION", audience: "HUMAN", mode: "TEXT", content: draft.trim() }),
      });
      if (!result.ok || !(await result.json()).ok) throw new Error();
      lock.current = false;
      setStatus("sent");
      setDraft("");
    } catch {
      setStatus("unknown");
    }
  }
  return <details className="my-3 rounded-xl border border-amber-200/30 p-3 text-sm">
    <summary className="cursor-pointer text-amber-100">رسالة مباشرة إلى {program.supervisor} · {program.title}</summary>
    <textarea disabled={status === "sending" || status === "unknown"} value={draft} onChange={e => { setStatus("idle"); setDraft(e.target.value); }} maxLength={1500}
      aria-label="رسالة للمشرف البشري" className="my-2 w-full rounded-lg bg-white/10 p-2 text-base" />
    <button type="button" disabled={!draft.trim() || status !== "idle"} onClick={send} className="rounded-lg bg-teal-700 p-2 disabled:opacity-50">إرسال لمشرف البرنامج البشري الحالي</button>
    <p role="status">{status === "sending" ? "جارٍ الإرسال…" : status === "sent" ? "أُرسلت الرسالة." : status === "unknown" ? "تعذّر تأكيد الإرسال. راجع المحادثة في صفحة الإشراف قبل إعادة المحاولة." : ""}</p>
  </details>;
}

type Reply = { answer: string; desk: string; intent?: string; actions?: { label: string; href: string }[] };

function answerActions(reply: Reply, program?: Program) {
  const actions = new Map<string, string>();
  for (const { href, label } of reply.actions ?? []) {
    if (/^\/(?:apply|dashboard)(?:[/?]|$)/.test(href)) actions.set(href, label);
  }
  const intent = reply.intent ?? "unknown";
  const fallback = Object.hasOwn(services, intent) ? services[intent] : [];
  for (const [label, href] of fallback) {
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
  desk: string; data: VisitData; program?: Program; answer: string;
  move: (id: string, walk: boolean) => void; canWalk: boolean;
};
export function CampusDesk({ desk, data, program, answer, move, canWalk }: Props) {
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState<Reply>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const ask = async () => {
    if (!question.trim() || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    const timer = window.setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch("/api/campus/talk", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desk, question: question.trim(), programId: program?.id }), signal: controller.signal,
      });
      const result = await res.json();
      if (res.ok && typeof result.answer === "string") setReply(result);
      else setReply({ desk, answer: result.error || "تعذّر الرد. جرّب فتح الخدمة مباشرة." });
    } catch {
      setReply({ desk, answer: "تعذّر الاتصال بالمكتب الآن. يمكنك استخدام روابط الخدمة." });
    } finally {
      window.clearTimeout(timer);
      setPending(false);
    }
  };
  const destination = reply?.desk === "exams-appeals" ? "faculty-exams" : reply?.desk;
  const target = directory.find(p => p.id === destination && p.id !== desk);
  const cards = data.cards.filter(c => {
    if (program && c.programId && c.programId !== program.id &&
        (c.label === "مراجعة المنحة" || !c.href.startsWith("/apply?program="))) return false;
    if (desk === "reception") return !!data.name && c.label !== "مراجعة المنحة" && !c.href.startsWith("/apply?program=");
    return c.desk === desk || (desk === "faculty-exams" && c.desk === "exams-appeals");
  });
  return <>
    <form className="mb-2 flex gap-2" onSubmit={e => { e.preventDefault(); void ask(); }}>
      <input value={question} onChange={e => setQuestion(e.target.value)} disabled={pending} maxLength={500}
        className="min-w-0 flex-1 rounded-xl border border-white/30 bg-white/10 px-3 py-2 text-base" autoComplete="off"
        aria-label="سؤال للدليل" placeholder="اكتب سؤالك للدليل…" />
      <button disabled={!question.trim() || pending} className="rounded-xl bg-teal-700 px-4 disabled:opacity-50">{pending ? "لحظة…" : "اسأل"}</button>
    </form>
    <CampusVoice disabled={pending} onText={s => setQuestion(s.slice(0,500))} answer={reply?.answer || answer} />
    {reply && <div aria-live="polite" className="my-2 whitespace-pre-line rounded-xl bg-sky-900/50 p-3 text-sm leading-6">
      {reply.answer}
      <div className="mt-2 flex flex-wrap gap-2">
        {answerActions(reply, program).map(([href, label]) =>
          <a key={href} href={href} target="_blank" rel="noopener noreferrer"
            className="rounded-lg bg-teal-800 px-3 py-2">{label} ↗</a>)}
      </div>
      {target && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => move(target.id,false)}>زيارة {target.role}</button>
        {canWalk && <button type="button" className="p-2 text-amber-200" onClick={() => move(target.id,true)}>أرشدني مشيًا</button>}
      </div>}
    </div>}
    {desk === "advisor" && program?.admissionId && program.supervisor && <MessageSupervisor program={program} />}
    {cards.length > 0 && <details open={desk !== "reception" && cards.length <= 5} className="my-3 text-sm">
      <summary className="cursor-pointer text-sky-100">{desk === "reception" ? "متابعة ملفي" : "الخدمات المتاحة"} ({cards.length})</summary>
      {cards.map((c, i) => <div key={i} className="my-2 rounded-xl border border-white/15 p-3">
        <b>{c.title}</b><p className="my-1 text-white/80">{c.detail}</p>
        <a href={c.href} target="_blank" rel="noopener noreferrer" className="inline-block rounded-lg bg-teal-700 px-3 py-2">{c.label} ↗</a>
        {desk === "reception" && <button type="button" className="p-2 text-amber-200" onClick={() => move(c.desk === "exams-appeals" ? "faculty-exams" : c.desk,false)}>زيارة المكتب</button>}
      </div>)}
    </details>}
  </>;
}
