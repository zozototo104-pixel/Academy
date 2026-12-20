"use client";
import { InRoomAction } from "./CampusService";

import {SharedSpace} from "./CampusPresence";
import {Reader} from "./CampusReader";
import { CampusPass } from "./CampusPass";
import { useEffect, useRef, useState } from "react";

export type Shelf = "research" | "book" | "unit" | "guide";
const labels = { research: "الأبحاث العلمية", book: "الكتب", unit: "المحاضرات الورقية", guide: "الأدلة الدراسية" };
type Publication = {
  readerKey?:string; readable?:boolean; downloadable?:boolean; id: string; title: string; author?: string; year?: string; semester?: number; program?: { titleAr: string };
  paperSerial?: string; abstract?: string; specialization?: string; publishedAt?: string; researcher?: { fullName: string };
};
type Catalogue = { items: Publication[]; more: boolean; programs: { id: string; titleAr: string }[] };
const initial = { q: "", program: "", semester: "", book: "", page: 1 };
const button = "rounded-lg border border-[#c5b799] px-3 py-2 text-sm font-bold hover:bg-amber-50";
const primary = "rounded-lg bg-[#125950] px-4 py-2 text-sm font-bold text-white hover:bg-[#0d453e]";

function Results({ kind, query, related, next }: {
  kind: Shelf; query: string; related: (book: Publication) => void; next: () => void;
}) {
  const [data, setData] = useState<Catalogue | null>();
  const [stars,saveStars]=useState<string[]>([]);
  const syncStars=(rows:Publication[])=>{
    try{saveStars(rows.filter(r=>r.readerKey&&JSON.parse(localStorage.getItem("campus.reader."+r.readerKey)||"null")?.star).map(r=>r.id));}
    catch{saveStars([]);}
  };
  const [reading,read]=useState<Publication>();
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    const timer = window.setTimeout(() => controller.abort(), 16000);
    fetch(query, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!current) return;
      const rows = kind === "research" ? result.submissions : result.items;
      if (!Array.isArray(rows)) throw Error();
      syncStars(rows);
      setData({ items: rows, more: kind === "research" ? result.pagination?.hasMoreSubmissions : result.more, programs: result.programs ?? [] });
    }).catch(() => { if (current) setData(null); }).finally(() => window.clearTimeout(timer));
    return () => { current = false; window.clearTimeout(timer); controller.abort(); };
  }, [kind, query, retry]);
  if (!data) return <p role="status" className="py-8 text-center">{data === undefined ? "جارٍ تحميل الفهرس…" :
    <button className={button} onClick={() => { setData(undefined); refresh(n => n + 1); }}>تعذّر تحميل الفهرس · أعد المحاولة</button>}</p>;
  return <>
    {reading&&<Reader id={reading.id} title={reading.title} kind={kind} close={()=>{read(undefined);syncStars(data.items);}}/>}
    <datalist id="library-programs">{data.programs.map(p => <option key={p.id} value={p.titleAr} />)}</datalist>
    {!data.items.length && <p role="status" className="py-8 text-center">لا توجد مواد منشورة مطابقة. جرّب كلمة أخرى أو امسح التصفية.</p>}
    <div className="grid gap-4 md:grid-cols-2">
      {[...data.items].sort((a,b)=>Number(stars.includes(b.id))-Number(stars.includes(a.id))).map((row, i) => <article key={row.id} className="flex min-w-0 flex-col rounded-xl border border-[#ddd4bf] bg-white p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <div aria-hidden="true" className="flex h-20 w-14 shrink-0 flex-col justify-between rounded-s-md border-r-4 border-black/20 py-3 text-center text-xs text-amber-100 shadow-md"
            style={{ background: ["#145852", "#233b58", "#794439", "#49365b"][i % 4] }}>
            <span>AACT</span><span className="mx-auto w-8 border-y border-amber-200 py-1">{kind === "research" ? "بحث" : kind === "unit" ? "درس" : kind === "guide" ? "دليل" : "كتاب"}</span>
          </div>
          <div className="min-w-0 break-words">
            <p className="text-xs font-bold text-teal-800">{row.specialization || row.program?.titleAr || labels[kind]}</p>
            <h3 className="my-1 text-lg font-black leading-7">{stars.includes(row.id)?"★ ":""}{row.title}</h3>
            <p className="text-xs text-slate-600">{[row.researcher?.fullName || row.author, row.year || row.publishedAt?.slice(0,4), row.semester && "الفصل " + row.semester].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        {kind === "research" ? <>
          {row.abstract && <details className="my-3 text-sm leading-7"><summary className="cursor-pointer font-bold">ملخّص البحث</summary><p className="whitespace-pre-line break-words">{row.abstract}</p></details>}
          <div className="mt-auto flex gap-2 pt-3">
            <InRoomAction className={primary} href={"/research/" + encodeURIComponent(row.paperSerial || row.id)} label="قراءة البحث"/>
            <a className={button} download href={"/api/public/academic-research?downloadSubmissionId=" + encodeURIComponent(row.id)}>تحميل البحث</a>
          </div>
        </> : !row.readable ? <b className="mt-auto pt-3 text-teal-900">ضمن اشتراك المكتبة</b> : <form method="post" action="/api/campus/library" target="_blank" rel="noopener" className="mt-auto flex flex-wrap gap-2 pt-4">
          <input type="hidden" name="id" value={row.id} /><input type="hidden" name="kind" value={kind} />
          <button className={primary} type="button" onClick={()=>read(row)}>مطالعة</button>
          <button className={button} name="action" value="read">فتح مستقل ↗</button>
          {row.downloadable && <button className={button} name="action" value="download">تحميل</button>}
          {kind === "book" && <button type="button" className={button} onClick={() => related(row)}>شروح الكتاب</button>}
        </form>}
      </article>)}
    </div>
    {data.more && <button className={primary + " mx-auto my-4 block"} onClick={next}>الصفحة التالية ←</button>}
  </>;
}

export function CampusLibrary({ start, close }: { start: Shelf; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [kind, shelf] = useState<Shelf>(start);
  const [filter, change] = useState(initial);
  const [specialty, setSpecialty] = useState("");
  const [draft, type] = useState("");
  const [related, select] = useState<Publication>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const dialog = modal.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  const open = (section: Shelf, item?: Publication) => {
    shelf(section); type(""); setSpecialty(""); select(item); change({ ...initial, book: item?.id ?? "" }); modal.current?.scrollTo(0,0);
  };
  const page = (step: number) => { change({ ...filter, page: filter.page + step }); modal.current?.scrollTo(0,0); };
  const research = kind === "research";
  const params = new URLSearchParams({ q: filter.q, page: String(filter.page), pageSize: "18" });
  if (!research) { params.set("kind", kind); params.set("semester", filter.semester); params.set("book", filter.book); }
  else if (filter.program) params.set("specialization", filter.program);
  const url = (research ? "/api/public/academic-research?" : "/api/campus/library?") + params;
  return <dialog data-campus-window="room" ref={modal} dir="rtl" aria-label="المكتبة العامة" onCancel={e => { e.preventDefault(); close(); }}
    className="m-auto h-[93dvh] w-[min(96vw,1050px)] max-w-[96vw] overflow-y-auto rounded-2xl bg-[#f8f5eb] text-[#142e44] backdrop:bg-black/70">
    <header className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-[#112b40] p-4 text-white">
      <div><h2 className="text-xl font-black text-[#f1d698]">المكتبة العامة</h2><p className="text-xs">أبحاث وكتب عامة وكتب للمشتركين</p></div>
      <button className="rounded-xl bg-white/10 px-3 py-2 text-sm" onClick={close}>إغلاق المكتبة ×</button>
    </header>
    <div className="p-4 sm:p-6">
      <SharedSpace place="library"/>
      <div className="mb-4 grid grid-cols-2 gap-2">
        <button aria-pressed={research} className={research ? primary : button} onClick={() => open("research")}>الأبحاث العلمية</button>
        <button aria-pressed={!research} className={research ? button : primary} onClick={() => open("book")}>الكتب وشروح الوحدات</button>
      </div>
      {!research && <div className="mb-3 flex flex-wrap gap-2">{(["book", "unit", "guide"] as const).map(k =>
        <button key={k} aria-pressed={kind === k} className={kind === k ? primary : button} onClick={() => open(k)}>{labels[k]}</button>)}</div>}
      {!research && <CampusPass plan="library" update={()=>refresh(n=>n+1)} />}
      {related && <button className={button + " mb-2"} onClick={() => open("unit")}>شروح {related.title} · إلغاء التصفية ×</button>}
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); change({ ...filter, page: 1, q: draft.trim(), program: specialty.trim() }); refresh(n => n+1); }}>
        <input aria-label="بحث المكتبة" type="search" maxLength={100} value={draft} list={research ? undefined : "library-programs"} onChange={e => type(e.target.value)}
          className="min-w-0 flex-auto rounded-lg border bg-white p-2" placeholder={research ? "عنوان البحث أو اسم الباحث" : "العنوان أو البرنامج أو المؤلف"} />
        {research ? <input aria-label="التخصص" placeholder="التخصص" className="min-w-0 rounded-lg border bg-white p-2" maxLength={100} value={specialty} onChange={e => setSpecialty(e.target.value)} /> :
          <select aria-label="الفصل" className={button} value={filter.semester} onChange={e => change({ ...filter, semester: e.target.value, page: 1 })}>
            <option value="">كل الفصول</option>{[1,2,3,4,5,6,7,8].map(n => <option key={n} value={n}>الفصل {n}</option>)}
          </select>}
        <button className={primary}>بحث وتحديث</button>
      </form>
      <div className="my-4 flex items-center justify-between text-sm">
        <b>{labels[kind]} · صفحة {filter.page}</b>
        {filter.page > 1 && <button className={button} onClick={() => page(-1)}>→ السابقة</button>}
      </div>
      <Results key={url + revision} kind={kind} query={url} related={row => open("unit", row)} next={() => page(1)} />
    </div>
  </dialog>;
}
