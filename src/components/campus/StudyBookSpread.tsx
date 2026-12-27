"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { seating } from "./campus-seats";

export type StudyBookSource = {
  id: string;
  title: string;
  hasFile: boolean;
  isUnitSource?: boolean;
};

export type StudyBookSection = {
  heading: string;
  body: string;
};

const control =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-teal-800 px-3 py-2 text-sm font-bold text-white transition hover:bg-teal-700 disabled:opacity-50";

/**
 * Natural 3D reading-desk close-up with upfront WebGL detection and a clear
 * Arabic architectural fallback. Strictly visual: never mutates official
 * progress, attendance, or grades.
 */
export function StudySeatStage({
  reading,
  turn,
  lecture = false,
}: {
  reading: boolean;
  turn: number;
  lecture?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<ReturnType<typeof seating> | null>(null);
  useEffect(() => {
    if (turn) stage.current?.flipPage(turn);
  }, [turn]);
  const watching = lecture && !reading;
  const watchRef = useRef(watching);
  useEffect(() => {
    watchRef.current = watching;
    stage.current?.lookAtBoard(watching);
  }, [watching]);
  const [failed, fail] = useState(
    () => typeof WebGL2RenderingContext === "undefined",
  );

  useEffect(() => {
    if (failed) return;
    const el = canvas.current;
    if (!el) return;
    let active = true;
    let scene: ReturnType<typeof seating> | undefined;
    const fallback = () => {
      if (active) fail(true);
    };
    el.addEventListener("webglcontextlost", fallback);
    void import("./campus-seats")
      .then(({ seating }) => {
        if (!active) return;
        scene = seating(el, () => {}, fallback, undefined, true);
        scene.focusReader();
        if (watchRef.current) scene.lookAtBoard(true);
        stage.current = scene;
      })
      .catch(fallback);
    return () => {
      stage.current = null;
      active = false;
      el.removeEventListener("webglcontextlost", fallback);
      scene?.dispose();
    };
  }, [failed]);

  const title = watching
    ? "مقعد المشاهدة · التسجيل لا يعتمد الحضور"
    : reading
      ? "مكتب القراءة · كتاب الوحدة مفتوح أمامك"
      : "جلست إلى مكتبك · اختر ما تريد دراسته";

  if (failed) {
    return (
      <div
        dir="rtl"
        data-campus-seat-fallback="true"
        className="rounded-xl border border-amber-300/35 bg-gradient-to-l from-[#10253c] via-[#173652] to-[#1e435d] p-3 text-white shadow-inner"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="text-sm text-amber-200">{title}</strong>
          <span className="rounded-full border border-amber-200/40 bg-slate-950/60 px-2.5 py-0.5 text-xs font-bold text-amber-100">
            العرض الخفيف
          </span>
        </div>
        <p className="mt-1 text-xs leading-5 text-slate-200">
          تعذّر تشغيل المشهد ثلاثي الأبعاد هنا، وتبقى جميع موادك الرسمية متاحة بالكامل. الجلوس أو تقليب الصفحات لا يسجّل حضورًا أو إكمالًا رسميًا.
        </p>
      </div>
    );
  }

  return (
    <div
      dir="rtl"
      data-campus-seat-stage="3d"
      className="relative overflow-hidden rounded-xl border border-amber-300/25 bg-[#152e41]"
    >
      <canvas
        ref={canvas}
        aria-label={
          watching
            ? "طالب جالس أمام سبورة المحاضرات"
            : "طالب جالس إلى مكتبه في قاعة المذاكرة"
        }
        className="pointer-events-none mx-auto block max-h-[24dvh] w-full object-contain"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/85 px-3 py-1.5 text-xs text-white">
        <strong className="text-amber-200">{title}</strong>
        <span className="text-slate-300">
          العرض المرئي لا يسجّل حضورًا أو إكمالًا رسميًا.
        </span>
      </div>
    </div>
  );
}

/**
 * Foreground realistic open-book spread for official unit reading inside
 * the Campus Study Hall. Uses only authorized sections from `/api/unit`
 * and delegates persistence exclusively to the official StudySave & parent
 * completion handler.
 */
export function StudyBookSpread({
  unitTitle,
  pages,
  page,
  zoom,
  query,
  loading,
  error,
  notice,
  saving,
  saved,
  original,
  others,
  closeLabel,
  bookmarkSlot,
  pulseSlot,
  onFlip,
  onJump,
  onZoom,
  onSearch,
  onSelectBook,
  onComplete,
  onClose,
  onFull,
}: {
  unitTitle?: string;
  pages: StudyBookSection[];
  page: number;
  zoom: number;
  query: string;
  loading: boolean;
  error: string;
  notice: string;
  saving: boolean;
  saved: boolean;
  original?: StudyBookSource;
  others: StudyBookSource[];
  closeLabel: string;
  bookmarkSlot?: ReactNode;
  pulseSlot?: ReactNode;
  onFlip: (delta: number) => void;
  onJump: (targetIndex: number) => void;
  onZoom: (nextZoom: number) => void;
  onSearch: (value: string) => void;
  onSelectBook: (source: StudyBookSource) => void;
  onComplete: () => void;
  onClose: () => void;
  onFull?: () => void;
}) {
  const leaf = useRef<HTMLElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const prevPage = useRef(page);
  const section = pages[page];

  useEffect(() => {
    const delta = Math.sign(page - prevPage.current);
    prevPage.current = page;
    if (
      !delta ||
      typeof window === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const motion = leaf.current?.animate(
      [
        {
          transform: `perspective(1000px) rotateY(${delta * 48}deg)`,
          opacity: 0.6,
        },
        { transform: "perspective(1000px) rotateY(0deg)", opacity: 1 },
      ],
      { duration: 380, easing: "ease-out" },
    );
    return () => motion?.cancel();
  }, [page]);

  const trimmedQuery = query.trim();
  const matches = trimmedQuery
    ? pages
        .map((p, index) => ({ p, index }))
        .filter(({ p }) => (p.heading + " " + p.body).includes(trimmedQuery))
    : [];

  const tocList = (
    <ol className="space-y-1 text-sm" aria-label="فهرس أقسام الوحدة">
      {pages.map((item, idx) => {
        const active = idx === page;
        return (
          <li key={idx}>
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onJump(idx)}
              className={
                "flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-right transition " +
                (active
                  ? "bg-teal-900 font-black text-amber-100 shadow-sm"
                  : "text-slate-800 hover:bg-amber-200/60")
              }
            >
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-900/15 text-xs font-black">
                {idx + 1}
              </span>
              <span className="min-w-0 flex-1 break-words leading-5">
                {item.heading}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );

  return (
    <div
      dir="rtl"
      data-campus-open-book="true"
      className="min-w-0 space-y-3 rounded-2xl border-2 border-[#c8a363]/60 bg-gradient-to-b from-[#4a2e1f] to-[#321e13] p-2.5 shadow-2xl sm:p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/20 pb-2.5">
        <button type="button" className={control} onClick={onClose}>
          {closeLabel}
        </button>
        <div className="min-w-0 flex-1 text-center">
          <strong className="block break-words text-base font-black text-amber-100">
            {unitTitle || "كتاب الوحدة الدراسية"}
          </strong>
          {pages.length > 0 && (
            <span className="text-xs font-bold text-amber-200/85">
              كتاب مفتوح · صفحة {page + 1} من {pages.length}
            </span>
          )}
        </div>
        {onFull && (
          <button type="button" className={control} onClick={onFull}>
            الوحدة كاملة ومرفقاتها
          </button>
        )}
      </header>

      {(original || others.length > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {original && (
            <button
              type="button"
              className={control}
              onClick={() => onSelectBook(original)}
            >
              الكتاب الأصلي · {original.title}
            </button>
          )}
          {others.length > 0 && (
            <details className="min-w-0 flex-1 rounded-xl bg-amber-50 p-2 text-slate-900">
              <summary className="min-h-11 cursor-pointer py-2 font-bold">
                كتب البرنامج المتاحة ({others.length})
              </summary>
              <div className="divide-y divide-amber-200/70">
                {others.map((item) => (
                  <button
                    type="button"
                    className="block min-h-11 w-full py-2 text-right font-semibold text-teal-900 hover:underline"
                    key={item.id}
                    onClick={() => onSelectBook(item)}
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-xl bg-white p-3 font-bold text-red-800">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-teal-900 p-3 font-bold text-white">
          {notice}
        </p>
      )}
      {loading && !error && (
        <p role="status" className="rounded-xl bg-white/10 p-4 text-center text-amber-100">
          جارٍ فتح الكتاب الرسمي…
        </p>
      )}
      {!loading && !error && !section && (
        <p className="rounded-xl bg-white/10 p-4 text-white">
          لم نجد أقسام قراءة في هذه الوحدة.
          {onFull ? " افتح الوحدة كاملة لمراجعة موادها." : ""}
        </p>
      )}

      {section && (
        <>
          {pulseSlot}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="بحث في الكتاب"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-amber-200/40 bg-white px-3 text-base text-slate-900"
              placeholder="ابحث داخل نص الوحدة…"
              value={query}
              onChange={(e) => onSearch(e.target.value)}
            />
            <button
              type="button"
              className={control}
              disabled={zoom >= 30}
              onClick={() => onZoom(zoom + 2)}
            >
              تكبير
            </button>
            <button
              type="button"
              className={control}
              disabled={zoom <= 16}
              onClick={() => onZoom(zoom - 2)}
            >
              تصغير
            </button>
          </div>

          {trimmedQuery && (
            <div
              className="max-h-36 overflow-auto rounded-xl border border-amber-300 bg-amber-50 p-2 text-slate-900"
              aria-live="polite"
            >
              {matches.length ? (
                matches.map(({ p, index }) => (
                  <button
                    type="button"
                    key={index}
                    className="block min-h-11 w-full rounded-lg px-2 text-right font-bold text-teal-950 underline hover:bg-amber-100"
                    onClick={() => {
                      onJump(index);
                      onSearch("");
                    }}
                  >
                    {index + 1} · {p.heading}
                  </button>
                ))
              ) : (
                <p className="p-2 text-sm">لا توجد نتيجة في هذه الوحدة.</p>
              )}
            </div>
          )}

          {/* Collapsible TOC for narrow mobile screens */}
          <details className="rounded-xl border border-[#d6be93] bg-[#f7eed7] p-2.5 text-slate-900 md:hidden">
            <summary className="min-h-11 cursor-pointer py-2 font-black text-teal-950">
              فهرس أقسام الوحدة ({pages.length}) · أنت في صفحة {page + 1}
            </summary>
            <div className="mt-2 border-t border-amber-900/15 pt-2">
              {tocList}
              {bookmarkSlot && <div className="mt-2 text-slate-700">{bookmarkSlot}</div>}
            </div>
          </details>

          {/* Realistic Open Two-Page Book Spread */}
          <div className="grid min-w-0 overflow-hidden rounded-2xl border-2 border-[#b9965b] bg-[#f9f1dc] shadow-[0_6px_0_#c8b087,0_10px_24px_rgba(0,0,0,0.45)] md:grid-cols-[240px_1fr]">
            {/* Facing Right Page (Desktop TOC + Bookmark) */}
            <aside className="hidden flex-col justify-between border-l-4 border-[#c9a86c] bg-gradient-to-l from-[#f3e6c7] to-[#faf3e1] p-4 text-slate-900 md:flex">
              <div className="space-y-3">
                <div className="border-b border-amber-900/20 pb-2">
                  <h4 className="text-sm font-black text-teal-950">
                    فهرس أقسام الوحدة
                  </h4>
                  <p className="mt-0.5 text-[11px] font-semibold text-slate-600">
                    التنقل هنا للمطالعة فقط؛ الإكمال يُحفظ عند الضغط على «تسجيل إكمال الوحدة».
                  </p>
                </div>
                <div className="max-h-[34dvh] overflow-y-auto overscroll-contain pl-1">
                  {tocList}
                </div>
              </div>
              {bookmarkSlot && (
                <div className="mt-3 border-t border-amber-900/15 pt-2 text-slate-700">
                  {bookmarkSlot}
                </div>
              )}
            </aside>

            {/* Left Active Reading Page */}
            <article
              style={{ fontSize: zoom, lineHeight: 1.9, overflowWrap: "anywhere" }}
              ref={leaf}
              key={page}
              dir="rtl"
              aria-live="polite"
              className="max-h-[48dvh] min-h-56 origin-right touch-pan-y overflow-y-auto overscroll-contain whitespace-pre-wrap bg-gradient-to-l from-[#efe1c2]/45 via-[#fffbf0] via-8% to-[#fffdf7] p-5 text-slate-900 sm:p-8"
              onTouchStart={(e) => {
                const t = e.touches[0];
                start.current =
                  e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
              }}
              onTouchEnd={(e) => {
                const from = start.current;
                start.current = null;
                if (!from || e.touches.length) return;
                const t = e.changedTouches[0];
                const dx = t.clientX - from.x;
                if (
                  Math.abs(dx) > 60 &&
                  Math.abs(dx) > 2 * Math.abs(t.clientY - from.y)
                ) {
                  onFlip(dx > 0 ? 1 : -1);
                }
              }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-amber-800/30 pb-2">
                <h3 className="font-black text-teal-950">{section.heading}</h3>
                <span className="rounded-full bg-amber-900/10 px-2.5 py-0.5 text-xs font-bold text-amber-950">
                  قسم {page + 1} / {pages.length}
                </span>
              </div>
              {section.body}
            </article>
          </div>

          <div className="text-amber-100 md:hidden">{bookmarkSlot}</div>

          <nav
            className="flex flex-wrap items-center justify-between gap-2 pt-1 text-white"
            aria-label="صفحات الوحدة"
          >
            <button
              type="button"
              className={control}
              disabled={!page}
              onClick={() => onFlip(-1)}
            >
              السابق
            </button>
            <span className="text-sm font-bold text-amber-100">
              {page + 1} من {pages.length}
            </span>
            {page + 1 < pages.length ? (
              <button
                type="button"
                className={control}
                onClick={() => onFlip(1)}
              >
                التالي
              </button>
            ) : (
              <button
                type="button"
                className={control}
                disabled={saving || saved}
                onClick={onComplete}
              >
                {saved
                  ? "تم تسجيل الإكمال"
                  : saving
                    ? "جارٍ الحفظ…"
                    : "تسجيل إكمال الوحدة"}
              </button>
            )}
          </nav>
        </>
      )}
    </div>
  );
}
