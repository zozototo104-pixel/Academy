"use client";

import type { ScheduleEntry } from "../../lib/campus-schedule";
import { InRoomAction } from "./CampusService";

export function CampusSchedule({ rows, office, join }: { join?:(id:string)=>(()=>void)|undefined; rows: ScheduleEntry[]; office?: () => void }) {
  if (!rows.length) return null;
  const button = "inline-flex min-h-11 items-center rounded-xl bg-teal-800 px-3 py-2 font-bold text-white";
  const render = (row: ScheduleEntry, i: number) => {
    const enter = row.sessionId && join?.(row.sessionId);
    return <div key={row.href + i} className="space-y-2 py-2">
    <strong className="text-teal-900">{i === 0 && !row.pending ? "أقرب موعد · " : ""}{row.kind}</strong>
    <p className="leading-6 [overflow-wrap:anywhere]">{row.detail}</p>
    {enter ? <button type="button" className={button} onClick={enter}>ادخل قاعة هذا اللقاء</button> : row.kind === "موعد إشراف" && office ?
      <button type="button" className={button} onClick={office}>فتح مكتب الاجتماعات</button> :
      <InRoomAction className={button} href={row.href} label={row.label}/>}
  </div>;
  };
  return <section aria-label="مواعيدي" className="my-2 min-w-0 rounded-2xl border border-teal-200 bg-teal-50 px-3 text-sm text-slate-900">
    {render(rows[0],0)}
    {rows.length>1 && <details className="border-t border-teal-200">
      <summary className="min-h-11 cursor-pointer py-3 font-bold">كل المواعيد ({rows.length})</summary>
      <div className="divide-y divide-teal-200">{rows.slice(1).map((row,i)=>render(row,i+1))}</div>
    </details>}
  </section>;
}
