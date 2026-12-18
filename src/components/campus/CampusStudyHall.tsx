"use client";
import { useEffect, useState } from "react";

// Study hall + live admin board. Data contract for the 3D scene (Hammoud):
// GET /api/campus/study -> { total, groups:[{kind,label,count}],
// people:[{seat,mine,kind, label?,name?,program?,title?,startedAt?}] }.
// Detail fields exist only for admin / assigned supervisor / self; students
// receive anonymous seated figures. This list view is the working fallback
// until the scene hall is dressed.
type Person = {
  seat: number | null;
  mine: boolean;
  kind: string;
  label?: string;
  name?: string;
  program?: string | null;
  title?: string;
  startedAt?: number;
};
type Hall = { total: number; groups: { kind: string; label: string; count: number }[]; people: Person[] };

export default function CampusStudyHall() {
  const [hall, setHall] = useState<Hall>();
  const [error, setError] = useState("");
  const [picked, pick] = useState<Person>();
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const r = await fetch("/api/campus/study", { cache: "no-store" });
        const value = await r.json();
        if (!active) return;
        if (!r.ok) { setError(value.error || "تعذّر تحميل قاعة المذاكرة."); return; }
        setError(""); setHall(value);
      } catch { if (active) setError("انقطع التحديث، نحاول مجددًا."); }
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return <section className="space-y-2 rounded-xl bg-[#10253c] p-3 text-sm text-white" aria-label="قاعة المذاكرة">
    <div className="flex flex-wrap justify-between gap-2">
      <b>قاعة المذاكرة · الموجودون الآن {hall?.total ?? "…"}</b>
      <span className="text-teal-200">{hall?.groups.map(g => `${g.label}: ${g.count}`).join(" · ")}</span>
    </div>
    {error && <p role="alert" className="text-amber-200">{error}</p>}
    {hall && !hall.people.length && <p>لا طالب يذاكر على المنصة الآن.</p>}
    <div className="flex flex-wrap gap-2">
      {hall?.people.map(p => <button key={String(p.seat)} type="button" onClick={() => pick(p)}
        className={"rounded-lg px-3 py-2 " + (p.mine ? "bg-amber-700" : "bg-teal-800")}>
        🪑 مقعد {p.seat}{p.name ? " · " + p.name : ""}
      </button>)}
    </div>
    <p className="text-[11px] leading-5 text-white/50">من يدرس وحدة أو واجبًا أو امتحانًا من المنصة يظهر هنا، ويختفي بعد ٣٥ ثانية من إغلاق صفحة الدراسة أو الخمول. الإدارة ترى تفاصيل الجميع، والمشرف طلابه المعيّنين له فقط، والطالب لا يرى تفاصيل غيره. حضور للعرض فقط، لا يدخل في حضور المحاضرات أو الدرجات.</p>
    {picked && <div className="rounded-lg bg-white/10 p-3">
      {picked.name ? <>
        <p><b>{picked.name}</b>{picked.program ? " · " + picked.program : ""}</p>
        <p>{picked.label}{picked.title ? ": " + picked.title : ""}</p>
        {picked.startedAt ? <p>منذ {new Date(picked.startedAt).toLocaleTimeString("ar")}</p> : null}
      </> : <p>طالب يذاكر الآن — تفاصيل نشاطه للإدارة ومشرفه فقط.</p>}
    </div>}
  </section>;
}
