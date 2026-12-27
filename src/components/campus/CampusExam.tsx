"use client";

import {ReopenAppeal} from "../aact/ReopenAppeal";
import StudentReminderBanner from "../aact/StudentReminderBanner";
import {InRoomAction} from "./CampusService";
import { ComprehensiveAttempt } from "../aact/ComprehensiveAttempt";
import { useEffect, useRef, useState } from "react";
import { invitationDisplayStatus } from "@/lib/comprehensive-exam-clock";
import { unitExamListCopy, type UnitExamListState } from "@/lib/unit-exam-list-state";
import { ExamSeatBanner, ExamStatusPill, semesterExamOfficialStatus, unitExamOfficialStatus } from "./ExamSeatStatus";

type Work = { total: number; missingTitles: string[] };
type Brief = {
  decision: { status: string } | null;
  periodEnded: boolean; periodEndAt: string | null; examTaken: boolean; pendingCount: number;
  provisionalAverage: number | null; units: Work & { graded: number }; assignments: Work & { submitted: number };
};
type Exam = {
  id: string; title: string; semester: number; decisionBrief?: Brief | null;
  progression?: { open: boolean; reasons?: string[] }; activityWindow?: { open: boolean; canResume?: boolean; message?: string };
  readiness?: { readyMarked: boolean }; tuitionGate?: { allowed: boolean; message?: string };
};
export type ExamRecord = {
  program: { id: string; titleAr: string }; enrollmentId: string; decisionActive: boolean; archiveMode?: string | null;
  semesterExams: Exam[]; units: { id: string; title: string; examId: string | null; semester: number;
    examSummary?: {detail:string;action?:"start"|"resume"|"appeal"};
    progression?: { open: boolean }; examListState?: UnitExamListState | null; bestScore?: number | null }[];
};

export function raiseState(data: ExamRecord, exam: Exam) {
  const b = exam.decisionBrief;
  if (data.archiveMode || !data.decisionActive || !data.enrollmentId || !b) return "راجع حالة الرفع في البرنامج.";
  const status = b.decision?.status ?? "NONE";
  if (status === "DECIDED") return "نتيجة الفصل معتمدة.";
  if (status === "RAISED") return "رُفعت النتيجة للإدارة بانتظار الاعتماد.";
  if (b.periodEnded) return "انتهى الفصل. تتابع المنصة الرفع التلقائي عند اكتمال الشروط.";
  if (status === "INTENT") return "طلب الرفع محفوظ وينتظر اكتمال شروط التصحيح.";
  if (!b.examTaken) return "لم يتأكد تقديم امتحان الفصل بعد. تحقّق من التسليم قبل الرفع.";
  if (!["NONE", "WITHDRAWN"].includes(status) || b.periodEnded !== false || b.examTaken !== true) return "راجع حالة الفصل.";
  return "";
}

const button = "my-2 rounded-lg bg-teal-700 px-3 py-2 font-bold disabled:opacity-50";
function Raise({ data, exam, refresh }: { data: ExamRecord; exam: Exam; refresh: () => void }) {
  const [review, show] = useState(false);
  const [consent, agree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, report] = useState("");
  const locked = useRef(false);
  const b = exam.decisionBrief;
  const state = raiseState(data, exam);
  if (state || !b) return <p>{state}</p>;

  async function submit() {
    if (!review || !consent || locked.current || state) return;
    locked.current = true;
    setBusy(true);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 18000);
    let posted = false;
    try {
      const programId = data.program.id;
      const check = await fetch("/api/progress?programId=" + encodeURIComponent(programId), { cache: "no-store", signal: controller.signal });
      if (!check.ok) throw Error();
      const current: ExamRecord = await check.json();
      const match = current.semesterExams.find(e => e.id === exam.id && e.semester === exam.semester);
      if (current.enrollmentId !== data.enrollmentId || current.program.id !== programId || !match ||
          raiseState(current, match) || JSON.stringify(match.decisionBrief) !== JSON.stringify(b)) {
        report("تغيّر السجل. لم يُرسل الطلب. حدّث الحالة وراجع النواقص مجددًا.");
        return;
      }
      posted = true;
      const res = await fetch("/api/progress", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "SEMESTER_DECISION", programId, semester: exam.semester, intent: "EARLY_FINISH", consentToZeros: consent }),
      });
      const result = await res.json();
      if (!res.ok || !result.ok) {
        report(result.error || "تعذّر تأكيد طلبك. حدّث الحالة قبل أي محاولة أخرى.");
        return;
      }
      report(result.decision?.status === "RAISED" ? "رُفعت نتيجة الفصل للإدارة بانتظار الاعتماد. راجع حالة الطلب في البرنامج."
        : result.decision?.status === "INTENT" ? "حُفظ طلبك وينتظر اكتمال التصحيح. لم تُرفع النتيجة بعد."
        : "راجع حالة طلبك في البرنامج قبل تكراره.");
    } catch {
      if (posted) {
        try {
          const verify = await fetch("/api/progress?programId=" + encodeURIComponent(data.program.id), { cache: "no-store" });
          if (verify.ok) {
            const official: ExamRecord = await verify.json();
            const officialStatus = official.semesterExams.find(e => e.id === exam.id && e.semester === exam.semester)?.decisionBrief?.decision?.status;
            if (officialStatus === "RAISED") {
              report("تبيّن بعد التحقق من السجل الرسمي أن نتيجة الفصل مرفوعة للإدارة بالفعل؛ لم يُكرَّر الإرسال.");
              return;
            }
            if (officialStatus === "INTENT") {
              report("تبيّن بعد التحقق من السجل الرسمي أن طلب الرفع محفوظ بالفعل وينتظر اكتمال التصحيح؛ لم يُكرَّر الإرسال.");
              return;
            }
          }
        } catch { /* fall through to honest verification notice */ }
      }
      report("تعذّر تأكيد النتيجة. حدّث الحالة وتحقق من سجل البرنامج قبل إعادة الطلب.");
    }
    finally { window.clearTimeout(timeout); setBusy(false); }
  }
  if (message) return <div role="status">{message}<button type="button" className={button} onClick={refresh}>تحديث الحالة</button></div>;
  if (!review) return <button type="button" className={button} onClick={() => show(true)}>مراجعة ورفع نتيجة الفصل {exam.semester} للاعتماد</button>;
  return <div className="mt-2 space-y-2 rounded-xl border border-amber-300 p-3">
    <b>{data.program.titleAr} · الفصل {exam.semester} · {exam.title}</b>
    <p>المعدل المؤقت {b.provisionalAverage ?? "غير متاح"} · بانتظار التصحيح {b.pendingCount}</p>
    <p>الوحدات المصحّحة {b.units.graded} من {b.units.total} · الواجبات المقدّمة {b.assignments.submitted} من {b.assignments.total}</p>
    {[...b.units.missingTitles, ...b.assignments.missingTitles].map((name,i) => <p key={i}>ناقص · {name}</p>)}
    <label className="block text-amber-100"><input type="checkbox" checked={consent} disabled={busy} onChange={e => agree(e.target.checked)} /> أطلب إنهاء هذا الفصل مبكرًا وأوافق على احتساب الأعمال غير المقدّمة صفرًا وإغلاق الفصل عند الاعتماد والتنازل عن استكمالها بعده.</label>
    <button type="button" className={button} disabled={busy || !consent} onClick={submit}>{busy ? "جارٍ التحقق…" : "تأكيد طلب رفع نتيجة الفصل للإدارة"}</button>
    <button type="button" disabled={busy} className="mx-2 underline" onClick={() => { agree(false); show(false); }}>إلغاء واستكمال أعمالي</button>
  </div>;
}

type Invitation = { id: string; title: string; expiresAt: string; status: string }

function Invitations({ data }: { data: ExamRecord }) {
  const [rows, setRows] = useState<Invitation[]>()
  const [selected, select] = useState<Invitation>()
  const [viewTime, setViewTime] = useState<number | null>(null)
  const time = useRef<{ server: number; received: number } | null>(null)
  const currentTime = () => time.current ? time.current.server + performance.now() - time.current.received : Date.now()
  const [revision, refresh] = useState(0)
  const url = "/api/campus/exam-invitations?" + new URLSearchParams({
    programId: data.program.id, enrollmentId: data.enrollmentId,
  })
  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error()
      const record = await response.json()
      if (!controller.signal.aborted) {
        const server = Date.parse(record.serverNow)
        time.current = { server: Number.isFinite(server) ? server : Date.now(), received: performance.now() }
        setViewTime(time.current.server)
        setRows(record.invitations)
      }
    }).catch(() => { if (!controller.signal.aborted) setRows(undefined) })
    return () => controller.abort()
  }, [url, revision])
  const hasPending = rows?.some(row => row.status === "PENDING")
  useEffect(() => {
    if (!hasPending || selected) return
    const update = () => {
      const anchor = time.current
      if (anchor) setViewTime(anchor.server + performance.now() - anchor.received)
    }
    const id = window.setInterval(update, 1000)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(id)
      document.removeEventListener("visibilitychange", update)
    }
  }, [hasPending, selected])
  if (selected) return <div role="dialog" aria-modal="true" aria-label="الامتحان الشامل"
    className="fixed inset-0 z-50 overflow-auto bg-white p-3 text-slate-900">
    <button className="min-h-11 underline" type="button" onClick={() => {
      if (!window.confirm("العودة إلى الركن؟ الوقت يستمر إذا كانت المحاولة جارية.")) return
      select(undefined)
      refresh(n => n + 1)
    }}>العودة إلى ركن الامتحان</button>
    <ComprehensiveAttempt key={selected.id} campus={{ url, invitationId: selected.id, enrollmentId: data.enrollmentId }}/>
  </div>
  return <details className="my-3">
    <summary className="min-h-11 cursor-pointer">دعوات الامتحان الشامل للمعادلة</summary>
    {!rows ? <button type="button" className={button} onClick={() => refresh(n => n + 1)}>إعادة التحقق من الدعوات</button>
      : !rows.length ? <p>لا تظهر دعوة باسم حسابك لهذا البرنامج. إن كنت تتوقع دعوة راجع مكتب القبول.</p>
      : rows.map(row => {
        const status = invitationDisplayStatus(row.status, row.expiresAt, viewTime ?? NaN)
        return <div className="my-2" key={row.id}>
        <p>{row.title}</p>
        {status === "PENDING" && <p>نهاية صلاحية الدعوة بتوقيت غزة · {new Date(row.expiresAt).toLocaleString("ar-PS", { timeZone: "Asia/Gaza" })}</p>}
        {status === "EXPIRED" ? <p>انتهى الوقت. راجع الإدارة.</p> :
          <button type="button" className={button} onClick={() => {
            if (status === "PENDING" && !window.confirm("بدء الامتحان الشامل الآن؟ يبدأ المؤقّت عند فتح الدعوة الصالحة.")) return
            if (invitationDisplayStatus(row.status, row.expiresAt, currentTime()) === "EXPIRED") {
              setRows(visible => visible?.map(x => x.id === row.id ? { ...x, status: "EXPIRED" } : x))
              refresh(n => n + 1)
              return
            }
            select(row)
          }}>{status === "PENDING" ? "بدء الامتحان الشامل" : status === "STARTED" ? "استئناف الامتحان الشامل" : "عرض نتيجة الشامل"}</button>}
      </div>})}
  </details>
}

export function CampusExam({ data, refresh }: { data: ExamRecord; refresh: () => void }) {
  if (data.archiveMode) {
    return <>
      <p>البرنامج مؤرشف، راجع حالة التسجيل والتجديد في البرنامج.</p>
      {data.archiveMode === "EXPIRED" && data.enrollmentId && (
        <div className="mt-3 rounded-xl bg-white p-2 text-slate-900">
          <StudentReminderBanner key={data.enrollmentId} enrollmentId={data.enrollmentId} archiveMode="EXPIRED" onRefreshStudy={refresh} />
        </div>
      )}
    </>;
  }
  const unitExamRows = data.units.filter(u => Boolean(u.examId));
  const activeCount =
    data.semesterExams.filter(e => semesterExamOfficialStatus(e).code === "active").length +
    unitExamRows.filter(u => unitExamOfficialStatus(u).code === "active").length;
  return <>
    <ExamSeatBanner
      programTitle={data.program.titleAr}
      semesterCount={data.semesterExams.length}
      unitCount={unitExamRows.length}
      activeCount={activeCount}
    />
    {data.enrollmentId && (
      <div className="my-2 rounded-xl bg-white p-2 text-slate-900">
        <StudentReminderBanner key={data.enrollmentId} enrollmentId={data.enrollmentId} archiveMode={null} onRefreshStudy={refresh} />
      </div>
    )}
    {data.enrollmentId && <Invitations key={data.enrollmentId} data={data}/>}
    {data.semesterExams.length>0 && <InRoomAction semesterPanel onReturn={refresh}
      href={"/dashboard/program/"+encodeURIComponent(data.program.id)+"?section=exams"}
      label="مراجعة شروط الفصل وتأكيد الجاهزية" className={button+" inline-flex min-h-11 items-center"}/>}
    {data.semesterExams.map(e => {
      const ready = (e.semester === 1 || e.progression?.open) && e.tuitionGate?.allowed && e.readiness?.readyMarked &&
        (e.activityWindow?.open || e.activityWindow?.canResume);
      const end = e.decisionBrief?.periodEndAt;
      const officialStatus = semesterExamOfficialStatus(e);
      return <div key={e.id} className="my-3 border-t border-white/30 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b>{e.title} · الفصل {e.semester}</b>
          <ExamStatusPill status={officialStatus} />
        </div>
        {end && <p>نهاية فترة الفصل بتوقيت غزة · {new Date(end).toLocaleString("ar-PS",{ timeZone:"Asia/Gaza" })}</p>}
        {!ready && <p>{e.progression?.reasons?.join(" · ") || e.tuitionGate?.message ||
          e.activityWindow?.message || (e.readiness?.readyMarked === false ?
            "راجع متطلبات الفصل وأكّد الجاهزية من الركن." : "تعذّر تأكيد إتاحة الامتحان. حدّث السجل.")}</p>}
        {ready && <InRoomAction onReturn={refresh} className="block min-h-11 py-2 underline" href={"/exam/"+encodeURIComponent(e.id)+"?kind=final"} label={"امتحان الفصل · "+e.title}/>}
        <Raise data={data} exam={e} refresh={refresh} />
      </div>;
    })}
    <details><summary className="cursor-pointer">اختبارات الوحدات والتماس إعادة الفتح</summary>
      {data.units.map(u => {
        if (!u.examId) return null;
        const copy = unitExamListCopy(u.examListState, u.progression?.open);
        const {status} = copy;
        const summary = u.examSummary;
        const officialStatus = unitExamOfficialStatus(u);
        // Opening /exam previews an available exam or resumes an already
        // started attempt. Only the official exam screen can start a new one.
        // Status and availability checks only refresh the read-only record.
        const opensExam = summary?.action === "resume" ||
          (summary?.action === "start" && u.progression?.open !== false) ||
          (!summary && u.examListState === "STARTED");
        const action = summary?.action === "resume" || (!summary && u.examListState === "STARTED") ? "متابعة المحاولة" :
          summary?.action === "start" && u.progression?.open !== false ? "معاينة اختبار الوحدة" :
          !summary || (u.examListState && ["PASSED","GRADING","REVIEW","UNPUBLISHED"].includes(u.examListState)) ? copy.action : null;
        return <div key={u.id} className="border-t border-white/30 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b>{u.title} · الفصل {u.semester}</b>
            <ExamStatusPill status={officialStatus} />
          </div>
          {status && <p>{status}</p>}
          {summary && <p>{summary.detail}</p>}
          {summary?.action==="appeal" && <ReopenAppeal context="exam" programId={data.program.id} semester={u.semester} unitId={u.id}/>}
          {typeof u.bestScore === "number" && <p>أفضل علامة معتمدة: {u.bestScore}</p>}
          {action && (opensExam
            ? <InRoomAction onReturn={refresh} className="block min-h-11 py-2 underline" href={"/exam/"+encodeURIComponent(u.examId)} label={action+" · "+u.title}/>
            : <button type="button" className="block min-h-11 py-2 text-start underline" onClick={refresh}>{action+" · "+u.title}</button>)}
        </div>;
      })}
      {!data.units.some(u => u.examId) && <p>لا يوجد اختبار وحدة ظاهر في سجلك.</p>}
    </details>
  </>;
}
