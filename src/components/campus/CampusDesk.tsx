"use client";
import {parseCampusNeutralTurns} from '@/lib/campus-dialogue-context';
import { createDialogueReference } from "./campus-dialogue-reference";
import { CampusSchedule } from "./CampusSchedule";
import { studentSchedule } from "../../lib/campus-schedule";

import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { campusScopedDashboardHref } from "../../lib/campus-dashboard-scope";
import { InRoomAction, canOpenService, PaymentGuide, ServiceFallback, type Service } from "./CampusService";
import {campusSuggestions} from "../../lib/campus-suggestions";
import { visits } from "./campus-services";
import { pathForView } from "../../lib/app-routes";
import { directory, halls } from "./campus-data";
import type { Shelf } from "./CampusLibrary";
import { campusFollowUpFields, campusLegacyActionArea, campusPartPresentation, campusPresentationParts, campusTurnDisposition, nextCampusFollowUp, type FollowUpState, type ReplyOutcome, type ReplyPart } from "./campus-reply-outcome";
import { AcademicAnswer } from "./CampusAcademic";
import { CampusPass } from "./CampusPass";
import {Review} from "./CampusHub";
import type {Profile} from "../../lib/campus-hub";
import CampusCall from "./CampusCall";
import { retryReadOnReconnect } from "./lecture-return-retry";
import { campusPublicReplyAction, campusReplyActionVisible } from "./campus-reply-action-scope";
import { CAMPUS_REPLY_CLIENT_TIMEOUT_MS } from "../../lib/campus-reply-timeout";

export type Program = import('../../lib/campus-context').CampusProgram;
export type VisitData = import('../../lib/campus-context').CampusContext;
type Card = VisitData["cards"][number];

// Read only the account key from the existing authenticated session endpoint.
async function campusViewer(signal: AbortSignal) {
  try {
    const response = await fetch("/api/auth/me", { cache: "no-store", signal });
    if (!response.ok) return undefined;
    const { user } = await response.json();
    if (user === null) return null;
    return typeof user?.id === "string" && user.id && typeof user.role === "string"
      ? JSON.stringify([user.id, user.role]) : undefined;
  } catch {
    return undefined;
  }
}

// HTTP clients may normalize list-like header whitespace (including WebKit).
// Decode one complete two-string tuple; never accept concatenated headers,
// unexpected fields, a different role, or an account with a different ID.
function canonicalCampusViewerHeader(value: string | null) {
  if (!value) return undefined;
  try {
    const decoded: unknown = JSON.parse(value);
    if (!Array.isArray(decoded) || decoded.length !== 2 ||
        !decoded.every(part => typeof part === "string" && part.length > 0)) return undefined;
    return JSON.stringify(decoded);
  } catch {
    return undefined;
  }
}

export function useVisitData(surface: React.RefObject<HTMLDivElement | null>, onRevoke: () => void) {
  const [data, setData] = useState<VisitData | null>();
  const [version, update] = useState(0);
  const [checkingService, setCheckingService] = useState(false);
  const [dialogueGeneration, invalidateDialogue] = useState(0);
  const viewer = useRef<string | null | undefined>(undefined);
  const viewerRole = useRef<string | undefined>(undefined);
  const onVerified = useRef<((fresh: VisitData) => void) | null>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const revoke = () => {
      onVerified.current = null;
      onRevoke();
      viewer.current = undefined;
      viewerRole.current = undefined;
      invalidateDialogue(n => n + 1);
      setData(undefined);
    };
    // Hide synchronously, before a background snapshot or a deferred React commit.
    const cover = () => {
      pending.current?.abort();
      if (surface.current) {
        surface.current.inert = true;
        surface.current.style.display = "none";
      }
      setCheckingService(true);
    };
    const refresh = () => {
      if (document.hidden) { cover(); return; }
      pending.current?.abort();
      const request = new AbortController();
      pending.current = request;
      const { signal } = request;
      const fail = () => {
        revoke();
        setData(null);
        setCheckingService(false);
      };
      retryReadOnReconnect(async () => {
        const before = await campusViewer(signal);
        if (signal.aborted) return true;
        if (before === undefined) {
          fail();
          return navigator.onLine !== false;
        }
        const prior = viewer.current;
        const priorRole = viewerRole.current;
        if (prior !== undefined && (prior !== before || (before === null && priorRole !== "GUEST"))) revoke();
        try {
          const response = await fetch("/api/campus/context", { cache: "no-store", signal });
          if (signal.aborted) return true;
          if (!response.ok) {
            fail();
            return ![408, 502, 503, 504].includes(response.status);
          }
          const next: VisitData = await response.json();
          if (signal.aborted) return true;
          const after = await campusViewer(signal);
          if (signal.aborted) return true;
          const restricted = next?.role === "DISABLED" || next?.role === "GUEST";
          const rawViewerHeader = response.headers.get("X-Campus-Viewer");
          const owner = canonicalCampusViewerHeader(rawViewerHeader);
          if (before !== after || !Array.isArray(next?.cards) || !Array.isArray(next?.programs)
              || (!before && (!restricted || rawViewerHeader !== null || next.programs.length > 0))
              || (before && restricted)
              || (!restricted && owner !== before)
              || (next.role === "GUEST" && Boolean(next.name))) {
            fail();
            return true;
          }
          if ((prior && (restricted || next.role === "UNVERIFIED"))
              || (priorRole !== undefined && priorRole !== next.role)) {
            revoke();
          }
          const proceed = prior && prior === before ? onVerified.current : null;
          onVerified.current = null;
          viewer.current = before;
          viewerRole.current = next.role;
          setData(next);
          proceed?.(next);
          setCheckingService(false);
          return true;
        } catch {
          if (signal.aborted) return true;
          fail();
          return navigator.onLine !== false;
        }
      }, signal);
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { cover(); refresh(); }
    };
    const visibility = () => { cover(); if (!document.hidden) refresh(); };
    const pageHide = () => { cover(); revoke(); };
    refresh();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pageHide);
    window.addEventListener("pageshow", restore);
    return () => {
      pending.current?.abort();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pageHide);
      window.removeEventListener("pageshow", restore);
    };
  }, [version, surface, onRevoke]);
  const retry = () => {
    pending.current?.abort();
    setCheckingService(true);
    update(n => n + 1);
  };
  const verifyArrival = (enter: (fresh: VisitData) => void) => {
    if (onVerified.current) return;
    onVerified.current = enter;
    retry();
  };
  return { data, checkingService, dialogueGeneration, retry, retryAfterService: retry, verifyArrival };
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
      <InRoomAction href={href} className="rounded-lg bg-teal-700 px-3 py-2" label={meeting?"متابعة طلب اللقاء في الإشراف":"فتح رسائل الإدارة"}/>
    </div>
    <p role="status">{notice}</p>
  </details>;
}

type Reply = { publicAccessCondition?: string; schedule?:ReturnType<typeof studentSchedule>; hallId?:string; source?: "ai" | "records"; outcome?: ReplyOutcome; parts?: ReplyPart[]; contextAmbiguous?: boolean; recordStatus?: "not-read"; failureReason?: string; answer: string; desk: string; intent?: string; researcher?: boolean; actions?: import("../../lib/campus-dialogue-contract").CampusReplyAction[] };
type ReplyText = Pick<Reply, "answer" | "source" | "intent" | "outcome" | "parts" | "failureReason" | "recordStatus">;
function ReplySource({ reply, hasAction = false }: { reply: ReplyText; hasAction?: boolean }) {
  if (reply.recordStatus === "not-read") return <p className="mb-1 text-xs text-teal-200">حوار عام · لم تُقرأ سجلات الحساب</p>;
  if (campusPresentationParts(reply.parts).length) return null;
  const { outcome, retry } = campusTurnDisposition(200, reply);
  if (outcome === "confirmation_required" && !hasAction) return null;
  if (outcome === "confirmation_required") return <p role="status" className="mb-1 text-xs text-teal-200">الإجراء بانتظار تأكيدك داخل الخدمة الرسمية.</p>;
  if (outcome === "unavailable" && reply.outcome === "unavailable") return <p role="status" className="mb-1 text-xs text-amber-200">تعذّر إكمال الطلب الآن</p>;
  if (outcome !== "answer" && !retry) return null;
  if (outcome === "answer" && reply.source === "records") return <p className="mb-1 text-xs text-teal-200">من سجل الأكاديمية</p>;
  const failure = { provider_error: "المزوّد رفض أو لم يرد", provider_timeout: "مهلة المزوّد", provider_rate_limited: "حد معدل المزوّد", provider_quota: "نفاد حصة المزوّد", provider_unavailable: "تعطل المزوّد", token_rejected: "رفض رموز الحقائق", invention_rejected: "رفض صياغة غير موثقة", campus_deadline: "انتهت مهلة المقر" }[reply.failureReason || ""];
  return reply.source ? <div className="mb-1 text-xs text-amber-200">{reply.source === "ai" ? "بمساعدة ذكاء المنصة" : "تعذّر صياغة الذكاء الآن" + (failure ? " — " + failure : "")}</div> : null;
}
function ReplyBody({ reply, renderAction }: { reply: ReplyText; renderAction?: (href: string, label: string, programId?: string) => ReactNode }) {
  const parts = campusPartPresentation(reply.parts, Boolean(renderAction));
  const labels = { answer: "الجواب", clarify: "بحاجة لتوضيح", denied: "غير متاح لحسابك", empty: "لا يظهر في السجل", unavailable: "تعذّر هذا الجزء", confirmation_required: "بانتظار تأكيدك في الخدمة الرسمية" };
  if (parts.length) return <ol aria-label="نتائج أجزاء السؤال" className="list-decimal space-y-2 ps-5">{parts.map(part => {
    const actions = renderAction ? part.actions
      .filter(({href}) => canOpenService(href) || href === "/campus" || href === "/campus#review" || href === "/campus#office")
      .map(({href,label,programId}) => renderAction(href,label,programId)).filter(Boolean) : [];
    const label = part.outcome === "confirmation_required" && !actions.length ? "النتيجة" : labels[part.outcome];
    return <li key={part.index} value={part.index}>
      <strong>{label}: </strong>{part.answer}
      {actions.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
    </li>;
  })}</ol>;
  if (reply.source !== "ai") return <p>{reply.answer}</p>;
  return reply.answer.split("\n\nشرح إضافي\n").map((part, i) => i === 0
    ? <p key={i} className="text-base leading-7 text-white">{part}</p>
    : <div key={i} className="mt-3 border-t border-white/20 pt-2"><strong className="block text-teal-200">شرح إضافي</strong>{part}</div>);
}

function answerActions(reply: Reply) {
  // Buttons come from the student's actual record cards only; no fixed
  // per-intent fallback buttons (e.g. researcher portal for a graduate).
  const actions = new Map<string, {label:string;programId?:string}>();
  for (const { href, label, programId } of reply.actions ?? []) {
    if (reply.actions?.some(other => other.href === href && other.programId !== programId)) continue;
    if (href === "/campus" || href === "/campus#review" || href === "/campus#office" || canOpenService(href)) actions.set(href, {label, programId});
  }
  return Array.from(actions);
}

type Props = {
  today?: ReactNode;
  greeting?: string;
  context?: ReactNode;
  shortcuts?: ReactNode;
  profile?:Profile;
  interest?:string;prior?:string;remember?:(topic:string)=>void;onInterest?:(id:string)=>void;
  desk: string; data: VisitData; program?: Program; initialQuestion?: string; questions?: string[];
  checkingService?: boolean;
  shortcutQuestion?: string | null;
  onShortcutConsumed?: () => void;
  openHall?: (hall:typeof halls[number],walk:boolean) => void;
  openLibrary?: (shelf: Shelf) => void;
  openService?: (service: Service) => void;
  verifyReplyAction?: (href: string, proceed: () => void, denied: () => void, programId?: string) => void;
  move: (id: string, walk: boolean, question?: string) => void; canWalk: boolean;
};
export function CampusDesk({ today,greeting,context,shortcuts,profile,interest,remember,onInterest,desk, data, program, initialQuestion = "", checkingService = false, shortcutQuestion, onShortcutConsumed, questions = [], openHall, openService, openLibrary, verifyReplyAction, move, canWalk }: Props) {
  const [filter, setFilter] = useState("");
  const offers = data.cards.filter(card => card.label === "فتح طلب الالتحاق" && card.href.startsWith("/apply?program="));
  const normalize = (value: string) => value.replace(/[أإآ]/g, "ا").replace(/[ً-ْـ]/g, "").toLowerCase().trim();
  const choices = offers.filter(card => normalize(card.title).includes(normalize(filter)));

  const [actionNotice, setActionNotice] = useState("");
  const action = (href: string, label: string, fromReply = false, programId?: string) => {
    // Public visitor actions keep their existing route contract. Authenticated
    // reply actions, unlike the separate options menu, recheck the same viewer.
    const withoutViewer = data.role === "GUEST" || data.role === "UNVERIFIED";
    const publicWithoutViewer = withoutViewer && campusPublicReplyAction(href);
    const checked = fromReply && !publicWithoutViewer && !!verifyReplyAction;
    const proceed = (open: () => void) => {
      setActionNotice("");
      if (fromReply && withoutViewer && !publicWithoutViewer) {
        setActionNotice("هذه الخدمة تحتاج تسجيل الدخول بحساب موثّق.");
        return;
      }
      if (checked) verifyReplyAction!(href, open, () => setActionNotice("تغيّرت إتاحة الخدمة في حسابك. اسأل الموظف مرة أخرى."), programId);
      else open();
    };
    if (href === "/campus#review") return <button key={href} type="button" className="min-h-11 rounded-lg bg-teal-700 px-3 py-2"
      onClick={event=>{
        const review=event.currentTarget.closest("#campus-dialogue-content")?.querySelector<HTMLDetailsElement>("[data-campus-review]");
        if (!review) return;
        proceed(() => {
          if (tab === "options") focusReview(review);
          else { reviewTarget.current = review; switchTab("options"); }
        });
      }}>{label}</button>;
    if (href === "/campus#office") return <button key={href} type="button" className="min-h-11 rounded-lg bg-teal-700 px-3 py-2"
      onClick={() => proceed(() => window.dispatchEvent(new CustomEvent("campus-office", { detail: { inbox: true } })))}>{label}</button>;
    const study = data.programs.find(p=>p.study && p.id===academicProgram?.id &&
      href==="/dashboard/program/"+encodeURIComponent(p.id)+"?section=units");
    if (study && openHall) return <button key={href} type="button" className="min-h-11 rounded-lg bg-teal-700 px-3 py-2"
      onClick={()=>proceed(()=>openHall(halls.find(h=>h.id==="study-hall")!,false))}>افتح خطة المذاكرة · {study.title}</button>;
    if (href==="/campus") return <button key={href} type="button" className="min-h-11 rounded-lg bg-teal-700 px-3 py-2"
      onClick={()=>proceed(()=>move("reception",false))}>{label}</button>;
    if (href.startsWith("/exam/")) return <InRoomAction key={href} className="min-h-11 rounded-lg bg-teal-700 px-3 py-2" href={href} label={label} verifyOpen={checked ? proceed : undefined}/>;
    if (checked && openService && canOpenService(href)) return <a key={href} href={campusScopedDashboardHref(href)}
      onClick={event => {
        event.preventDefault();
        proceed(() => openService({href,label}));
      }} onAuxClick={event => event.preventDefault()} className="inline-block rounded-lg bg-teal-700 px-3 py-2">{label}</a>;
    if (checked) return <p key={href} role="status">هذه الخدمة غير متاحة هنا حاليًا.</p>;
    const inline = openService && canOpenService(href);
    return <a key={href} href={campusScopedDashboardHref(href)} target="_blank" rel="noopener noreferrer"
      onClick={event => {
        if (inline && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          openService({ href, label });
        }
      }} className="inline-block rounded-lg bg-teal-700 px-3 py-2">{label}{inline ? "" : " ↗"}</a>;
  };
  const replyAction = (href: string, label: string, programId?: string) =>
    campusReplyActionVisible(href, data, programId) ? action(href, label, true, programId) : null;
  const [question, setQuestion] = useState(initialQuestion);
  const [submitted, setSubmitted] = useState("");
  const [reply, setReply] = useState<Reply>();
  const [pending, setPending] = useState(false);
  const [retryQuestion, setRetryQuestion] = useState("");
  const reference = useRef<ReturnType<typeof createDialogueReference> | null>(null);
  const followUp = useRef<FollowUpState>({topics:[],ambiguous:false});
  const [history, setHistory] = useState<Array<{ question: string } & ReplyText>>([]);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [tab, setTab] = useState<"chat" | "options">("chat");
  const tabId = useId();
  const tabList = useRef<HTMLDivElement>(null);
  const reviewTarget = useRef<HTMLDetailsElement | null>(null);
  function focusReview(review: HTMLDetailsElement) {
    review.open=true;
    (review.querySelector("textarea") || review.querySelector("button"))?.focus();
    review.scrollIntoView({block:"center"});
  }
  useEffect(() => {
    if (tab !== "options" || !reviewTarget.current) return;
    const review = reviewTarget.current;
    reviewTarget.current = null;
    if (review.isConnected) focusReview(review);
  }, [tab]);
  function switchTab(next: "chat" | "options") {
    if (next==="options") setVoiceOpen(false);
    setTab(next);
  }
  const voiceId = useId();
  const transcript = useRef<HTMLDivElement>(null);
  const activeTurn = useRef<HTMLDivElement>(null);
  const completed = useRef(false);
  const request = useRef<AbortController | null>(null);
  const scopeKey = JSON.stringify([desk, program?.id ?? "", data.role ?? "", data.name ?? ""]);
  const previousScopeKey = useRef(scopeKey);
  useEffect(() => {
    if (previousScopeKey.current === scopeKey) return;
    previousScopeKey.current = scopeKey;
    const current = request.current;
    request.current = null;
    current?.abort();
    reference.current = null;
    followUp.current = { topics: [], ambiguous: false };
    completed.current = false;
    setPending(false);
    setReply(undefined);
    setSubmitted("");
    setRetryQuestion("");
    setHistory([]);
    setActionNotice("");
  }, [scopeKey]);
  useEffect(() => () => {
    const current = request.current;
    request.current = null;
    current?.abort();
  }, []);
  useEffect(() => {
    const scroll = transcript.current;
    const turn = activeTurn.current;
    if (scroll && turn) {
      scroll.scrollTop += turn.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8;
    }
  }, [submitted, pending, tab]);
  const ask = async (text: string, voice = false) => {
    const asked = text.trim();
    if (!asked || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setTab("chat");
    // Archive what the student saw, but keep only successful questions in model context.
    // Retrying the same failed turn replaces it instead of duplicating it in the log.
    if (reply && submitted && (completed.current || submitted !== asked)) {
      const previousTurn = { question: submitted, answer: reply.answer, source: reply.source, intent: reply.intent, outcome: reply.outcome,
        parts: reply.parts === undefined ? undefined : campusPartPresentation(reply.parts, false).map(({index,outcome,answer})=>({index,outcome,answer})),
        failureReason: reply.failureReason, recordStatus: reply.recordStatus };
      setHistory(turns => [...turns.slice(-9), previousTurn]);
    }
    completed.current = false;
    setPending(true);
    setRetryQuestion("");
    setQuestion(asked);
    setSubmitted(asked);
    setFilter("");
    setReply(undefined);
    setActionNotice("");
    // Connectivity is only a hint. A failed fetch cannot establish non-delivery.
    const offlineAtStart = navigator.onLine === false;
    const timer = window.setTimeout(() => controller.abort(), CAMPUS_REPLY_CLIENT_TIMEOUT_MS);
    try {
      const dialogue = reference.current ??= createDialogueReference();
      // This component is keyed by dialogue generation, role context,
      // desk and programme. Reuse only neutral no-record exchanges, never
      // a rendered invoice, grade, record reference or action as authority.
      const neutralTurns = parseCampusNeutralTurns([
        ...history.filter(turn=>turn.recordStatus==="not-read").map(turn=>({question:turn.question,answer:turn.answer})),
        ...(reply?.recordStatus==="not-read"&&submitted?[{question:submitted,answer:reply.answer}]:[]),
      ]);
      const res = await fetch("/api/campus/talk", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...dialogue.fields(), desk, voice, question: asked, programId: program?.id ?? (data.programs.length === 1 ? data.programs[0].id : undefined), ...campusFollowUpFields(followUp.current), ...(neutralTurns.length?{neutralDialogue:neutralTurns}:{}) }), signal: controller.signal,
      });
      // Preserve the HTTP decision even when a gateway returns HTML.
      const result = res.ok ? await res.json() : await res.json().catch(() => null);
      if (request.current !== controller) return;
      if (res.ok && typeof result?.answer === "string" && result.answer.trim()) {
        dialogue.accept(result);
        setReply(result);
        const disposition = campusTurnDisposition(res.status, result);
        followUp.current = nextCampusFollowUp(followUp.current, res.status, result, asked);
        if (disposition.retry) {
          setRetryQuestion(asked);
          return String(result.answer);
        }
        if (!disposition.useAsAntecedent) {
          completed.current = true;
          setQuestion("");
          return String(result.answer);
        }
        completed.current = true;
        setQuestion("");
        const matches = offers.filter(card => normalize(asked).includes(normalize(card.title)));
        if(!matches.length && result.intent==="register" && interest && /عليه|فيه|لهذا البرنامج|بهذا البرنامج/.test(asked)){
          matches.push(...offers.filter(c=>c.title===interest));
        }
        const selected=matches.length===1?matches[0]:undefined;
        if(selected?.programId) onInterest?.(selected.programId);
        remember?.(visits.find(v=>v.id===result.intent)?.label || directory.find(p=>p.id===(result.desk||desk))?.role || "");
        // Finding a matching service is not confirmation. Its official
        // action stays visible below the reply until the user chooses it.
        return String(result.answer);
      }
      else {
        followUp.current = nextCampusFollowUp(followUp.current, res.status, undefined, asked);
        if (campusTurnDisposition(res.status, undefined).retry) setRetryQuestion(asked);
        const detail = typeof result?.error === "string" ? result.error.trim() : "";
        const answer = res.status === 401 ? "يتطلب هذا الطلب تسجيل الدخول. تحقّق من جلستك."
          : res.status === 403 ? detail || "هذا الطلب غير مسموح في جلستك الحالية."
          // Keep the API's explicitly public, actionable message; never echo arbitrary gateway text.
          : res.status === 503 ? detail === "تعذّر قراءة بيانات المقر حاليًا. أعد المحاولة أو افتح الخدمة مباشرة."
            ? detail : "تعذّر الوصول مؤقتًا. خدمة الحوار غير متاحة الآن؛ يمكنك إعادة المحاولة لاحقًا."
          : res.ok ? "تعذّرت قراءة ردّ الخدمة. يمكنك إعادة إرسال السؤال."
          : detail || "تعذّر الحصول على ردّ من خدمة الحوار. يمكنك إعادة المحاولة.";
        setReply({ desk, answer });
      }
    } catch (error) {
      if (request.current === controller) {
        setRetryQuestion(asked);
        const answer = controller.signal.aborted
          ? "انتهت مهلة انتظار الرد. قد يكون سؤالك وصل إلى الخدمة."
          : error instanceof SyntaxError ? "تعذّرت قراءة ردّ الخدمة. يمكنك إعادة إرسال السؤال."
          : offlineAtStart ? "أشار المتصفح إلى انقطاع الاتصال عند الإرسال. تعذّر تأكيد وصول سؤالك."
          : "تعذّر استلام الرد. قد يكون سؤالك وصل إلى الخدمة. تحقّق من اتصالك.";
        setReply({ desk, answer });
      }
    } finally {
      window.clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  };
  const submitShortcut = useEffectEvent((question: string) => {
    onShortcutConsumed?.();
    void ask(question);
  });
  useEffect(() => {
    if (checkingService || !shortcutQuestion) return;
    // Defer until this desk is mounted. An abandoned mount cancels its send.
    const queued = window.setTimeout(() => submitShortcut(shortcutQuestion), 0);
    return () => window.clearTimeout(queued);
  }, [checkingService, shortcutQuestion]);
  const academicProgram = program ?? (data.programs.length === 1 ? data.programs[0] : undefined);
  const openMeetings = openHall ? () => openHall(halls.find(h=>h.id==="meetings")!,false) : undefined;
  const hall = halls.find(h=>h.id===reply?.hallId);
  const destination = reply?.desk === "exams-appeals" ? "faculty-exams" : reply?.desk;
  const target = directory.find(p => p.id === destination && p.id !== desk);
  const availableCards = data.cards.filter(c => {
    if (data.staffSummary || (desk==="reception" && context && data.role==="STUDENT")) return false;
    if (c.sessionId && academicProgram?.lectures && c.programId===academicProgram.id && ["reception","lecturer"].includes(desk)) return false;
    if (c.label === "منحة ممتلئة") return false;
    if (program && c.programId && c.programId !== program.id &&
        (c.desk === "finance-scholarships" || !c.href.startsWith("/apply?program="))) return false;
    if (desk === "reception") return !!data.name && c.label !== "مراجعة المنحة" && !c.href.startsWith("/apply?program=");
    return c.desk === desk || (desk === "faculty-exams" && c.desk === "exams-appeals");
  });
  // Keep the waiting student's next step visible even with a large catalogue.
  const switchCard = desk === "admissions-officer" && academicProgram
    ? availableCards.find(c => c.programId === academicProgram.id && c.href.startsWith("/campus/counter/cohorts?"))
    : undefined;
  const cards = availableCards.filter(c => c !== switchCard);
  const grantNotice = !data.staffSummary && desk === "finance-scholarships"
    ? data.grantStatus === "verified"
      ? cards.some(card => card.label === "مراجعة المنحة") ? null : program
        ? "لا تظهر منح متاحة لبرنامج «" + program.title + "» حاليًا."
        : "لا تظهر منح عامة متاحة حاليًا."
      : data.grantStatus === "unverified" ? "تعذّر التحقق من كل المنح الآن. القائمة الظاهرة قد لا تكون كاملة." : null
    : null;
  const canOfferVoice = !!data.name && data.role!=="VISITOR" && data.role!=="UNVERIFIED" && data.role!=="DISABLED" &&
    (!data.programs.length || data.programs.some(p=>p.state!=="EXPIRED")) && (profile?.voice!==false || data.admin);
  const legacyActions = reply && campusLegacyActionArea(reply.parts) && !reply.schedule?.length
    ? answerActions(reply).map(([href, {label, programId}]) => replyAction(href, label, programId)).filter(Boolean) : [];
  const outgoing = "ms-auto w-fit max-w-[92%] whitespace-pre-line break-words rounded-2xl rounded-ee-sm bg-teal-800 px-3.5 py-2.5 text-sm leading-6 text-white [overflow-wrap:anywhere]";
  const incoming = "me-auto w-fit max-w-[94%] whitespace-pre-line break-words rounded-2xl rounded-es-sm border border-sky-200/15 bg-[#182941] px-3.5 py-2.5 text-sm leading-6 text-slate-100 [overflow-wrap:anywhere]";
  if (checkingService && data.role === "GUEST") return <p role="status">جارٍ التحقق من الحساب…</p>;
  return <div dir="rtl" className="flex min-h-0 flex-1 flex-col">
    <div ref={tabList} role="tablist" aria-label="الحوار وخيارات الموظف"
      className="flex shrink-0 gap-1 border-b border-white/10 bg-[#111e31] px-3 sm:px-4"
      onKeyDown={event=>{
        if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key==="Home"?"chat":event.key==="End"?"options":tab==="chat"?"options":"chat";
        switchTab(next);
        tabList.current?.querySelector<HTMLButtonElement>(next==="chat"?"[data-tab=chat]":"[data-tab=options]")?.focus();
      }}>
      {(["chat","options"] as const).map(name=><button key={name} type="button" role="tab" data-tab={name}
        id={tabId+"-"+name} aria-controls={tabId+"-"+name+"-panel"} aria-selected={tab===name} tabIndex={tab===name?0:-1}
        className="min-h-11 rounded-t-lg border-b-2 border-transparent px-3 text-sm font-bold text-slate-300 focus-visible:outline-2 focus-visible:outline-teal-300 aria-selected:border-teal-300 aria-selected:text-white"
        onClick={()=>switchTab(name)}>{name==="chat"?"المحادثة":"خيارات الموظف"}</button>)}
    </div>
    <div role="tabpanel" id={tabId+"-chat-panel"} aria-labelledby={tabId+"-chat"} hidden={tab!=="chat"}
      className={tab==="chat"?"flex min-h-0 flex-1 flex-col":"hidden"}>
    <div ref={transcript} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-3 sm:px-4">
    {today}
    {greeting && <p className={incoming+" mb-3"}>{greeting}</p>}
    <p className="mb-2 text-xs text-sky-100">قد يعالج مزوّد ذكاء المنصة نص السؤال الحالي. لا تكتب كلمات مرور أو أكواد إعفاء أو بيانات شخصية.</p>
    <div role="log" aria-label="رسائل المحادثة مع الموظف" className="mt-3 space-y-2">
    {history.map((turn,i)=><div key={i} className="space-y-2">
      <p className={outgoing}><span className="sr-only">أنت: </span>{turn.question}</p>
      <div className={incoming}><span className="sr-only">الموظف: </span><ReplySource reply={turn}/><ReplyBody reply={turn}/></div>
    </div>)}
    {submitted && <div ref={activeTurn} className="space-y-2">
      <p className={outgoing}><span className="sr-only">أنت: </span>{submitted}</p>
      {pending && <p role="status" className={incoming}>جارٍ تجهيز الرد…</p>}
    </div>}
    {reply && <div className={incoming+" my-2"}>
      <span className="sr-only">الموظف: </span>
      <ReplySource reply={reply} hasAction={legacyActions.length > 0}/>
      {retryQuestion && <button type="button" disabled={pending}
        className="mb-2 block min-h-11 rounded-lg border border-amber-300/60 px-3 py-2 text-amber-100"
        onClick={() => void ask(retryQuestion)}>أعد محاولة نفس السؤال</button>}
      <ReplyBody reply={reply} renderAction={replyAction}/>
      {actionNotice && <p role="status" className="text-amber-200">{actionNotice}</p>}
      <Review desk={desk} intent={reply.intent} rate key={submitted}/>
      {campusLegacyActionArea(reply.parts) && <>
      {reply.schedule?.length ? <CampusSchedule rows={reply.schedule} office={openMeetings}/> : null}
      {hall && openHall && <div className="my-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={()=>openHall(hall,false)}>فتح {hall.role}</button>
        {canWalk && <button type="button" className="rounded-lg bg-white/10 p-2" onClick={()=>openHall(hall,true)}>دلّني مشيًا إلى {hall.role}</button>}
      </div>}
      {openLibrary && (["research","lesson","progress","library"].includes(reply.intent ?? "") || /كتب|كتاب|مكتبة|أبحاث|بحوث/.test(submitted)) &&
        <div className="my-2 flex flex-wrap gap-2">
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("book")}>كتب المكتبة العامة</button>
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("unit")}>شروح الوحدات</button>
          <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => openLibrary("research")}>الأبحاث العلمية</button>
        </div>}
      {data.name && academicProgram && academicProgram.study && !reply.answer.includes("اختر البرنامج المقصود") && (
        ["progress", "semester-two"].includes(reply.intent ?? "")
          ? <AcademicAnswer key={academicProgram.id + submitted} programId={academicProgram.id} question={submitted} exams={false} />
          : ["appeal", "attempts", "renew", "raise-result"].includes(reply.intent ?? "") &&
            <ExamRecordDisclosure key={academicProgram.id + submitted} programId={academicProgram.id} question={submitted} />
      )}
      {reply.intent === "escalate" && <PaymentGuide contactOnly />}
      {!reply.source && openService && <ServiceFallback open={openService} />}
      {(reply.intent === "pay" || (reply.intent === "scholarship" && /أدفع|ادفع|أسدد|اسدد|الدفع/.test(submitted))) && <PaymentGuide />}
      {reply.source === 'records' && reply.publicAccessCondition && !reply.answer.includes(reply.publicAccessCondition) && (
        <aside aria-label="شرط إتاحة الخدمة" className="mt-3 rounded-lg border border-white/20 bg-black/20 p-3 text-sm leading-6">
          <strong className="block text-teal-200">شرط إتاحة الخدمة</strong>
          <p>{reply.publicAccessCondition}</p>
        </aside>
      )}
      {legacyActions.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{legacyActions}</div>}
      {reply.intent === "register" && offers.length > 0 && <div className="my-3 rounded-xl bg-black/20 p-3">
        <label className="block font-bold">تقديم الطلب من المكتب
          <input type="search" value={filter} onChange={e => setFilter(e.target.value)} placeholder="ابحث باسم البرنامج أو التخصص"
            className="my-2 block w-full rounded-lg border border-white/30 bg-white/10 p-2 text-base" />
        </label>
        <div className="max-h-48 space-y-2 overflow-y-auto">
          {choices.map(card => <div key={card.href}>{replyAction(card.href, "تقديم · " + card.title)}</div>)}
          {!choices.length && <p>لم أجد برنامجًا بهذا الاسم ضمن البرامج المفتوحة. جرّب جزءًا من الاسم.</p>}
        </div>
      </div>}
      {target && <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="rounded-lg bg-teal-700 p-2" onClick={() => move(target.id,false,submitted)}>زيارة {target.role}</button>
        {canWalk && <button type="button" className="p-2 text-amber-200" onClick={() => move(target.id,true,submitted)}>أرشدني مشيًا</button>}
      </div>}
      </>}
    </div>}
    </div>
    </div>
    <div className="shrink-0 border-t border-white/15 bg-[#101e31] px-3 pb-[max(.75rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-4">
      {canOfferVoice && voiceOpen && <div id={voiceId} className="max-h-[24dvh] overflow-y-auto">
        <CampusPass plan="voice" disabledOffice={profile?.voice===false}>{allowLive=><CampusCall desk={desk} programId={academicProgram?.id} allowLive={allowLive} pitch={profile?.pitch} ask={text=>ask(text,true)} disabled={pending} />}</CampusPass>
      </div>}
      <form aria-label="إرسال سؤال للموظف" className="flex min-w-0 items-center gap-2" onSubmit={e => { e.preventDefault(); void ask(question); }}>
        <input value={question} onChange={e => setQuestion(e.target.value)} disabled={pending} maxLength={500}
          className="min-h-11 min-w-0 flex-1 rounded-2xl border border-white/25 bg-white/10 px-3 text-base placeholder:text-slate-300 focus-visible:outline-2 focus-visible:outline-teal-300" autoComplete="off"
          aria-label="سؤال للدليل" placeholder={reply ? "تابع بسؤال آخر…" : "اكتب سؤالك للموظف…"} />
        {canOfferVoice && <button type="button" aria-controls={voiceOpen?voiceId:undefined} aria-expanded={voiceOpen}
          aria-label={voiceOpen?"إخفاء خيارات المحادثة الصوتية الحيّة":"خيارات المحادثة الصوتية الحيّة"}
          onClick={()=>setVoiceOpen(value=>!value)}
          className="min-h-11 shrink-0 rounded-xl border border-white/20 px-2.5 text-sm font-bold hover:bg-white/10">{voiceOpen?"أخفِ الصوت":"الصوت"}</button>}
        <button type="submit" disabled={!question.trim() || pending}
          className="min-h-11 shrink-0 rounded-xl bg-teal-700 px-3 text-sm font-bold disabled:opacity-50">{pending ? "لحظة…" : "إرسال"}</button>
      </form>
    </div>
    </div>
    <div role="tabpanel" id={tabId+"-options-panel"} aria-labelledby={tabId+"-options"} hidden={tab!=="options"}
      className={tab==="options"?"min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 sm:px-4":"hidden"}>
      {context}
    {desk==="support" && data.role==="GUEST" && <div className="mb-3 text-sm">
      {action("/forgot-password", "استعادة كلمة المرور")}
    </div>}
    {(desk==="reception" ? !context : ["advisor","lecturer"].includes(desk)) &&
      <CampusSchedule rows={studentSchedule(data,academicProgram)} office={openMeetings}/>}
    {switchCard && <section className="mb-3 rounded-xl border border-amber-200/40 bg-slate-900/60 p-3 text-sm">
      <strong>{switchCard.title}</strong>
      <p className="my-2 leading-6">{switchCard.detail}</p>
      {action(switchCard.href, "مراجعة التحويل المجاني")}
    </section>}
    {data.admin&&openHall&&<div className="mb-3 flex flex-wrap gap-2">
      <strong>متابعة الإدارة · {data.name}</strong>
      {halls.filter(h=>h.id==="study-hall"||h.id==="lecture-hall").map(h=>
        <button type="button" key={h.id} className="rounded-lg bg-teal-700 p-2" onClick={()=>openHall(h,false)}>متابعة {h.role}</button>)}
    </div>}
    {questions.length > 0 && <div aria-label="أسئلة مقترحة" className="mb-2 flex flex-wrap gap-2">
      {campusSuggestions(desk,data,academicProgram,questions).map(text => <button key={text} type="button" disabled={pending}
        className="rounded-full bg-[#1b2c4d] px-3 py-2 text-sm hover:bg-[#24365c] disabled:opacity-50"
        onClick={() => { void ask(text); }}>{text}</button>)}
    </div>}
    {profile?.faq.map(({q},i)=><button key={i} className="m-1 rounded-lg bg-teal-800 p-2 text-sm" disabled={pending} onClick={()=>void ask(q)}>{q}</button>)}

    {desk === "advisor" && program?.supervisor && !program.applicantOnly && program.supervisor !== "المشرف الأكاديمي الذكي" &&
      <MessageDraft key={"meeting-" + program.id} program={program} office="الإشراف" question={submitted} meeting />}
    {!data.admin && data.role!=="UNVERIFIED" && data.name && (reply || desk === "administration" || desk === "support") &&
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
    {shortcuts}
    </div>
  </div>;
}

function ExamRecordDisclosure({ programId, question }: { programId: string; question: string }) {
  const [open, setOpen] = useState(false);
  const recordId = useId();
  return <div className="my-2">
    <button type="button" aria-expanded={open} aria-controls={recordId}
      className="min-h-11 rounded-lg border border-white/20 px-3 text-sm"
      onClick={() => setOpen(value => !value)}>
      {open ? "إخفاء سجل الامتحانات والالتماسات" : "عرض سجل الامتحانات والالتماسات الكامل"}
    </button>
    <div id={recordId} hidden={!open}>
      {open && <AcademicAnswer programId={programId} question={question} exams />}
    </div>
  </div>;
}
