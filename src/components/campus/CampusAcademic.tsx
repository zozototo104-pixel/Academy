"use client";

import { useEffect, useRef, useState } from "react";
import { academicSummary } from "./campus-academic";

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
      <a className="mt-2 inline-block rounded-xl bg-teal-700 px-3 py-2" href={"/dashboard/program/" + encodeURIComponent(programId)} target="_blank" rel="noopener noreferrer">افتح البرنامج ↗</a>
    </div>}
  </div>;
}
