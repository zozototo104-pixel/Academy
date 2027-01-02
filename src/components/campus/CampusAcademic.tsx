"use client";

import { useEffect, useRef, useState } from "react";
import {InRoomAction} from "./CampusService";
import { CampusExam, type ExamRecord } from "./CampusExam";
import { academicSummary, studyFacts } from "./campus-academic";

export default function CampusAcademic({ programId }: { programId: string }) {
  const [lines, setLines] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function check() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setLines(undefined);
    const timer = window.setTimeout(() => controller.abort(), 20000);
    async function read(url: string) {
      try {
        const r = await fetch(url, { cache: "no-store", signal: controller.signal });
        return r.ok ? await r.json() : undefined;
      } catch { return undefined; }
    }
    const id = encodeURIComponent(programId);
    const [progress, grades, history] = await Promise.all([
      read("/api/progress?programId=" + id),
      read("/api/program-exam/appeal?programId=" + id),
      read("/api/reopen-appeals?view=status"),
    ]);
    window.clearTimeout(timer);
    setLines(academicSummary(programId, progress, grades?.attempts, history?.appeals));
    setBusy(false);
  }
  return <div className="my-2 rounded-xl bg-white/5 p-3 text-sm leading-6">
    <button type="button" disabled={busy} onClick={check} className="font-bold text-amber-200">
      {busy ? "جارٍ التحقق…" : "تحقّق من الفصول والامتحانات والاعتراضات"}
    </button>
    {lines && <div aria-live="polite">
      {lines.length ? lines.map(line => <p key={line} className="my-2">{line}</p>) : <p>لا توجد تفاصيل إضافية للعرض.</p>}
      <p>تظهر أهلية التماس إعادة التسليم على بطاقة الواجب في البرنامج.</p>
      <InRoomAction className="block py-3 underline" href={"/dashboard/program/"+encodeURIComponent(programId)+"?section=appeals"} label="نتائج الامتحانات والاعتراضات"/>
    </div>}
  </div>;
}

// Loaded only for questions about the selected student's own programme.
// Results are rendered locally, never attached to the agent conversation.
export function AcademicAnswer({ programId, question, exams }: { programId: string; question: string; exams: boolean }) {
  const [revision, refresh] = useState(0);
  return <RecordView key={revision} exams={exams} question={question} programId={programId} refresh={() => refresh(n => n + 1)} />;
}

function RecordView({ programId, question, exams, refresh }: { programId: string; question: string; exams: boolean; refresh: () => void }) {
  const [record, setRecord] = useState<ExamRecord>();
  const [lines, setLines] = useState<string[]>();
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => controller.abort(), 10000);
    async function read(url: string) {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        return response.ok ? await response.json() : undefined;
      } catch { return undefined; }
    }
    const id = encodeURIComponent(programId);
    void Promise.all([
      read("/api/progress?programId=" + id + (exams ? "&examSummary=1" : "")),
      exams ? read("/api/program-exam/appeal?programId=" + id) : undefined,
      exams ? read("/api/reopen-appeals?view=status") : undefined,
    ]).then(([progress, grades, appeals]) => {
      if (!active) return;
      if (progress?.program?.id !== programId) {
        setLines(["تعذّر تأكيد بيانات البرنامج المحدد. تحقق من تسجيل الدخول وتفعيل الدراسة ثم أعد المحاولة."]);
        return;
      }
      if (exams && Array.isArray(progress.semesterExams) && Array.isArray(progress.units)) setRecord(progress);
      setLines(exams ? academicSummary(programId, progress, grades?.attempts, appeals?.appeals)
        : studyFacts(programId, progress, question));
    }).catch(() => {
      if (active) setLines(["تعذّر عرض التفاصيل الدراسية. راجع سجل البرنامج."]);
    }).finally(() => window.clearTimeout(timer));
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [programId, question, exams]);
  return <section className="my-3 rounded-lg bg-black/20 p-3">
    <strong>من سجل البرنامج</strong>
    {!lines ? <p>جارٍ التحقق…</p> : lines.length ? lines.map((line, i) => <p key={i}>{line}</p>) : <p>لم تظهر محاولات أو متطلبات إضافية.</p>}
    {record && <CampusExam data={record} refresh={refresh} />}
    {lines && <button type="button" className="mx-2 underline" onClick={refresh}>تحديث السجل</button>}
    <InRoomAction className="block py-3 underline" href={"/dashboard/program/"+encodeURIComponent(programId)+(exams?"?section=appeals":"?section=units")} label={exams?"نتائج الامتحانات والاعتراضات":"وحدات البرنامج"}/>
  </section>;
}
