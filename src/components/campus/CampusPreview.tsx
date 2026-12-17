"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CAMPUS_ROOMS,
  CAMPUS_STAFF,
  roomLabel,
  type CampusRoomId,
  type CampusStaff,
} from "./campus-data";
import type { CampusSceneApi } from "./campus-scene";

type Status = "loading" | "ready" | "error";

export default function CampusPreview() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<CampusSceneApi | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [progress, setProgress] = useState(0);
  const [degraded, setDegraded] = useState<string[]>([]);
  const [nearId, setNearId] = useState<string | null>(null);
  const [room, setRoom] = useState<CampusRoomId | "corridor">("lobby");
  const [talkingTo, setTalkingTo] = useState<CampusStaff | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  const [night, setNight] = useState(false);
  const [overview, setOverview] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const joystickId = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    let api: CampusSceneApi | null = null;
    // three.js is fetched here and nowhere else, so /campus is the only
    // route that ever pays for the 3D bundle.
    (async () => {
      // Signage is drawn on canvas, so Cairo must be in before the scene
      // is built or every plaque falls back to a system font.
      await Promise.race([
        Promise.all([
          document.fonts.load("800 92px Cairo"),
          document.fonts.load("700 52px Cairo"),
        ]).catch(() => []),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
      const { createCampusScene } = await import("./campus-scene");
      if (cancelled || !canvasRef.current) return;
      api = createCampusScene(canvasRef.current, {
        onNear: setNearId,
        onRoom: setRoom,
        onProgress: (fraction) => { if (!cancelled) setProgress(fraction); },
        onDegraded: (files) => { if (!cancelled) setDegraded(files); },
      });
      apiRef.current = api;
      // The loading screen is real: it stays until every texture, person
      // and piece of furniture is in and the first frame has rendered.
      await api.whenReady;
      if (!cancelled) setStatus("ready");
    })()
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
      api?.dispose();
      apiRef.current = null;
    };
  }, []);

  const openDialogue = useCallback((person: CampusStaff) => {
    setTalkingTo(person);
    setTopicId(null);
    setShowMap(false);
    apiRef.current?.setPaused(true);
  }, []);

  const closeDialogue = useCallback(() => {
    setTalkingTo(null);
    setTopicId(null);
    apiRef.current?.setPaused(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDialogue();
      if ((e.key === "Enter" || e.key.toLowerCase() === "f") && !talkingTo && nearId) {
        const person = CAMPUS_STAFF.find((p) => p.id === nearId);
        if (person) openDialogue(person);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeDialogue, nearId, openDialogue, talkingTo]);

  const near = CAMPUS_STAFF.find((p) => p.id === nearId) ?? null;
  const topic = talkingTo?.topics.find((t) => t.id === topicId) ?? null;

  const moveJoystick = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    let y = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    const length = Math.hypot(x, y);
    if (length > 1) { x /= length; y /= length; }
    setKnob({ x, y });
    apiRef.current?.setJoystick(x, y);
  };
  const endJoystick = () => {
    joystickId.current = null;
    setKnob({ x: 0, y: 0 });
    apiRef.current?.setJoystick(0, 0);
  };

  const goTo = (id: CampusRoomId) => {
    setShowMap(false);
    setOverview(false);
    apiRef.current?.teleport(id);
  };

  return (
    <main dir="rtl" className="fixed inset-0 overflow-hidden bg-[#0c1424] font-cairo text-white">
      {/* Site announcements belong to the platform shell, not to a
          full-screen 3D room: hidden here, in campus code only. The root
          layout itself is untouched — see docs/campus-preview.md. */}
      <style>{`.site-announcements-shell { display: none !important; }`}</style>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        aria-label="مقر الأكاديمية ثلاثي الأبعاد القابل للتجول"
      />

      {/* Header */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 p-2 sm:p-4">
        <div className="pointer-events-auto rounded-2xl border border-white/15 bg-[#0d1628]/90 px-2.5 py-1.5 sm:px-4 sm:py-2.5 shadow-xl">
          <h1 className="whitespace-nowrap text-[12px] font-black leading-tight sm:text-xl">مقر الأكاديمية الافتراضي</h1>
          <p className="text-[10px] leading-4 text-sky-200/90 sm:text-xs">
            {roomLabel(room)} · معاينة تجريبية
          </p>
        </div>
        <div className="pointer-events-auto flex flex-wrap justify-end gap-1.5">
          <button type="button" onClick={() => setShowMap((v) => !v)} className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]">
            الخريطة
          </button>
          <button
            type="button"
            onClick={() => { const next = !overview; setOverview(next); apiRef.current?.setOverview(next); }}
            className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]"
          >
            {overview ? "خلف الشخصية" : "علوي"}
          </button>
          <button
            type="button"
            onClick={() => { const next = !night; setNight(next); apiRef.current?.setNight(next); }}
            className="rounded-full border border-white/15 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs shadow-lg hover:bg-[#16233d]"
          >
            {night ? "نهاري" : "ليلي"}
          </button>
          <a href="/" className="rounded-full border border-[#c9a45c]/50 bg-[#0d1628]/90 px-2 py-1 text-[10px] font-bold sm:px-3.5 sm:py-2 sm:text-xs text-[#e8cd96] shadow-lg hover:bg-[#16233d]">
            خروج
          </a>
        </div>
      </header>

      {degraded.length > 0 && status === "ready" && (
        <div role="alert" className="absolute inset-x-3 top-16 z-30 mx-auto flex max-w-xl items-center justify-between gap-2 rounded-2xl border border-amber-300/50 bg-[#2a1f08]/95 px-3 py-2 text-[12px] leading-5 text-amber-100 shadow-2xl sm:top-20">
          <span>تعذّر تحميل بعض عناصر المشهد ({degraded.length})، فقد ترى بديلًا بسيطًا أو قطعة ناقصة. هذا ليس الشكل الطبيعي.</span>
          <button type="button" onClick={() => window.location.reload()} className="shrink-0 rounded-full bg-amber-300 px-3 py-1.5 font-black text-[#241a05]">إعادة المحاولة</button>
        </div>
      )}

      {showMap && (
        <section className="absolute inset-x-3 top-24 z-30 mx-auto max-w-xl rounded-3xl border border-white/15 bg-[#0d1628]/96 p-4 shadow-2xl sm:top-28" aria-label="خريطة المقر">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-black">أقسام المقر</h2>
            <button type="button" onClick={() => setShowMap(false)} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold">إغلاق</button>
          </div>
          {/* Plan, north rooms above the lobby, admissions on the right */}
          <div dir="ltr" className="mb-3 grid grid-cols-4 gap-1.5 text-center text-[11px] font-bold">
            {(["support", "administration", "supervisors", "admissions"] as CampusRoomId[]).map((id) => (
              <button key={id} type="button" onClick={() => goTo(id)} className={`min-h-16 rounded-xl border p-2 ${room === id ? "border-[#c9a45c] bg-[#24365c]" : "border-white/15 bg-white/5 hover:bg-white/10"}`}>
                {CAMPUS_ROOMS.find((r) => r.id === id)?.name}
              </button>
            ))}
            <div className="col-span-4 rounded-lg bg-white/5 py-1 text-white/60">الممر الرئيسي</div>
            <button type="button" onClick={() => goTo("lobby")} className={`col-span-4 min-h-12 rounded-xl border p-2 ${room === "lobby" ? "border-[#c9a45c] bg-[#24365c]" : "border-white/15 bg-white/5 hover:bg-white/10"}`}>
              البهو والاستقبال
            </button>
          </div>
          <ul className="space-y-1.5">
            {CAMPUS_ROOMS.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 rounded-xl bg-white/5 px-3 py-2">
                <span className="text-sm"><b>{r.name}</b> <span className="text-white/60">— {r.tagline}</span></span>
                <button type="button" onClick={() => goTo(r.id)} className="shrink-0 rounded-full bg-[#1f6f8b] px-3 py-1.5 text-xs font-bold hover:bg-[#2787a8]">اذهب</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {status === "loading" && (
        <div className="absolute inset-0 z-40 grid place-items-center bg-[#0c1424]">
          <div className="w-[min(320px,84vw)] text-center">
            <div className="mx-auto mb-5 grid h-20 w-20 place-items-center rounded-full border-2 border-[#c9a45c]/70 bg-[#13203c] text-sm font-black tracking-widest text-[#e8cd96] shadow-2xl">
              AACT
            </div>
            <p className="text-lg font-black">جارٍ تجهيز مقر الأكاديمية…</p>
            <p className="mt-1 text-sm text-white/60">الخامات والأشخاص والأثاث، ثم يفتح الباب</p>
            <div
              className="mt-5 h-2 overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="تقدم تحميل المقر"
            >
              <div
                className="h-full rounded-full bg-[#c9a45c] transition-[width] duration-300"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs font-bold text-[#e8cd96]">{Math.round(progress * 100)}%</p>
          </div>
        </div>
      )}

      {status === "error" && !talkingTo && (
        <section className="absolute inset-0 z-40 overflow-y-auto bg-[#0c1424] p-4 pt-24">
          <div className="mx-auto max-w-xl">
            <h2 className="mb-1 text-lg font-black">تعذّر تشغيل العرض ثلاثي الأبعاد على هذا الجهاز</h2>
            <p className="mb-4 text-sm text-white/70">
              لم تنهَر الصفحة: هذه أقسام المقر ومكاتبها المتخصصة، واختر أي مكتب لعرض مسارات معاينته.
              جرّب متصفحًا أحدث أو فعّل تسريع الرسوميات للتجول نفسه.
            </p>
            {CAMPUS_ROOMS.map((r) => (
              <div key={r.id} className="mb-3 rounded-2xl border border-white/12 bg-white/5 p-3">
                <h3 className="font-black">{r.name}</h3>
                <p className="mb-2 text-xs text-white/60">{r.tagline}</p>
                {CAMPUS_STAFF.filter((p) => p.room === r.id).map((p) => (
                  <button key={p.id} type="button" onClick={() => openDialogue(p)} className="mb-1.5 block w-full rounded-xl bg-[#16233d] px-3 py-2.5 text-right text-sm hover:bg-[#1d2f52]">
                    <b>{p.role}</b> <span className="text-white/60">— {p.specialty}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {status === "ready" && !talkingTo && (
        <>
          <p className="pointer-events-none absolute bottom-3 right-3 z-10 hidden max-w-[240px] rounded-xl bg-[#0d1628]/80 px-3 py-2 text-[11px] leading-5 text-white/75 sm:block">
            المشي: WASD أو الأسهم · تدوير الكاميرا: اسحب المشهد أو Q وE · التحدث: اقترب ثم F
          </p>
          <p className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-xl bg-[#0d1628]/80 px-3 py-2 text-[11px] text-white/75 sm:hidden">
            العصا للمشي · اسحب للكاميرا
          </p>

          {near && (
            <button
              type="button"
              onClick={() => openDialogue(near)}
              className="absolute bottom-28 left-1/2 z-20 -translate-x-1/2 rounded-full border border-[#e8cd96] bg-[#1f6f8b] px-4 py-2.5 text-[13px] font-black shadow-2xl hover:bg-[#2787a8] sm:bottom-24"
            >
              تحدث مع {near.role}
            </button>
          )}

          {/* Touch joystick, physically bottom-left in both directions */}
          <div
            role="application"
            aria-label="عصا تحكم المشي"
            className="absolute bottom-4 left-4 z-20 h-24 w-24 touch-none rounded-full border border-white/25 bg-[#0d1628]/55 shadow-2xl sm:h-28 sm:w-28"
            onPointerDown={(e) => { joystickId.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); moveJoystick(e); }}
            onPointerMove={(e) => { if (joystickId.current === e.pointerId) moveJoystick(e); }}
            onPointerUp={endJoystick}
            onPointerCancel={endJoystick}
          >
            <div className="absolute inset-0 grid place-items-center text-[10px] font-bold text-white/45">امشِ</div>
            <div
              className="absolute left-1/2 top-1/2 h-11 w-11 rounded-full border border-[#e8cd96]/80 bg-[#24365c]/95 shadow-xl"
              style={{ transform: `translate(calc(-50% + ${knob.x * 26}px), calc(-50% + ${knob.y * 26}px))` }}
            />
          </div>
        </>
      )}

      {talkingTo && (
        <section
          className="absolute inset-x-0 bottom-0 z-50 max-h-[82dvh] overflow-y-auto rounded-t-3xl border-t border-[#c9a45c]/50 bg-[#0d1628]/98 p-4 shadow-2xl sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-[460px] sm:rounded-3xl sm:border"
          aria-label={`حوار ${talkingTo.role}`}
        >
          <div className="mb-2 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-black">{talkingTo.role}</h2>
              <p className="text-xs text-sky-200/85">{talkingTo.specialty}</p>
            </div>
            <button type="button" onClick={closeDialogue} className="shrink-0 rounded-full bg-white/10 px-3.5 py-1.5 text-xs font-bold hover:bg-white/20">
              إغلاق والعودة للمشي
            </button>
          </div>
          <p className="mb-3 rounded-xl border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-[12px] leading-5 text-amber-100">
            معاينة تجريبية: هذا المكتب غير متصل بحسابك أو بيانات المنصة بعد، فلا يعرض سعرًا أو حالة أو جوابًا شخصيًا.
            بعد الربط سيقرأ الحقائق الحية أولًا ثم يشرحها، لا قواعد منسوخة ولا تخمين.
          </p>
          <p className="mb-3 leading-7 text-white/92">{topic ? topic.answer : talkingTo.greeting}</p>
          <div className="flex flex-wrap gap-2">
            {talkingTo.topics.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTopicId(t.id)}
                className={`rounded-full px-3.5 py-2 text-[13px] font-bold ${topicId === t.id ? "bg-[#c9a45c] text-[#141c2e]" : "bg-[#1b2c4d] hover:bg-[#24365c]"}`}
              >
                {t.question}
              </button>
            ))}
            {topic && (
              <button type="button" onClick={() => setTopicId(null)} className="rounded-full bg-white/10 px-3.5 py-2 text-[13px] font-bold">
                سؤال آخر
              </button>
            )}
          </div>
        </section>
      )}
    </main>
  );
}
