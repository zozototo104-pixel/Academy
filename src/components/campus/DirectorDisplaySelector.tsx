"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DirectorDisplayMode, DirectorDisplayOption } from "@/lib/campus-director-anam";

type ActiveSessionView = {
  id: string;
  mode: "anam_free" | "anam_paid";
  simulated: boolean;
  startedAt: string;
  expiresAt: string;
  ttlSeconds: number;
  personaKey: string;
};

type DisplayResponse = {
  defaultMode: "local_3d";
  options: DirectorDisplayOption[];
  simulated: boolean;
  mockScenario: string | null;
  humanVsDigitalNotice: string;
  activeSession: ActiveSessionView | null;
};

const cardBase = "rounded-xl border p-3 text-sm transition-colors";

export function DirectorDisplaySelector({
  bookingId,
  preview = false,
  mockScenario,
  cleanupToken = 0,
}: {
  bookingId?: string;
  preview?: boolean;
  mockScenario?: string | null;
  cleanupToken?: number;
}) {
  const [data, setData] = useState<DisplayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<DirectorDisplayMode>("local_3d");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const activeSessionRef = useRef<ActiveSessionView | null>(null);
  const effectiveScenario = (() => {
    if (mockScenario !== undefined) return mockScenario;
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("anamScenario");
  })();

  useEffect(() => {
    activeSessionRef.current = data?.activeSession ?? null;
  }, [data?.activeSession]);

  const sendEndKeepalive = useCallback((sessionId?: string | null) => {
    if (!sessionId) return;
    try {
      void fetch("/api/campus/director/display", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        keepalive: true,
        body: JSON.stringify({ action: "end", sessionId }),
      });
    } catch {
      // Unload cleanup is best-effort; server TTL enforces hard expiry.
    }
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const qs = effectiveScenario ? `?scenario=${encodeURIComponent(effectiveScenario)}` : "";
      const response = await fetch(`/api/campus/director/display${qs}`, {
        cache: "no-store",
        credentials: "same-origin",
        signal,
      });
      if (signal?.aborted) return;
      if (!response.ok) {
        setError("تعذّر فحص خيارات العرض من الخادم. يبقى العرض المحلي 3D متاحًا.");
        setData(null);
        return;
      }
      const payload = (await response.json()) as DisplayResponse;
      if (signal?.aborted) return;
      setData(payload);
      if (payload.activeSession) {
        setSelected(payload.activeSession.mode);
      } else {
        setSelected("local_3d");
      }
    } catch {
      if (!signal?.aborted) {
        setError("تعذّر الاتصال بخادم جاهزية العرض. يبقى العرض المحلي 3D متاحًا.");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [effectiveScenario]);

  useEffect(() => {
    const controller = new AbortController();
    const startId = window.setTimeout(() => { void load(controller.signal); }, 0);
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onHide = () => {
      if (activeSessionRef.current) {
        sendEndKeepalive(activeSessionRef.current.id);
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.clearTimeout(startId);
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("pagehide", onHide);
      if (activeSessionRef.current) {
        sendEndKeepalive(activeSessionRef.current.id);
      }
    };
  }, [load, sendEndKeepalive]);

  const endSession = useCallback(async (silent = false) => {
    const sessionId = activeSessionRef.current?.id;
    if (!sessionId) {
      setSelected("local_3d");
      setConsent(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/campus/director/display", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ action: "end", sessionId }),
      });
      if (!response.ok) {
        if (!silent) setError("تعذّر إنهاء الجلسة من الخادم، لكن العرض عاد إلى 3D محليًا.");
      } else if (!silent) {
        setNotice("تم إنهاء جلسة Anam التجريبية والعودة إلى شخصية 3D المحلية دون أي صرف.");
      }
    } catch {
      if (!silent) setError("انقطع الاتصال أثناء الإنهاء. تم إرجاع الواجهة إلى 3D محليًا.");
    } finally {
      activeSessionRef.current = null;
      setData((prev) => (prev ? { ...prev, activeSession: null } : prev));
      setSelected("local_3d");
      setConsent(false);
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (cleanupToken > 0 && activeSessionRef.current) {
      void endSession(true);
    }
  }, [cleanupToken, endSession]);

  const startSession = async (mode: "anam_free" | "anam_paid") => {
    if (!consent || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/campus/director/display", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          action: "start",
          mode,
          consent: true,
          bookingId: preview ? undefined : bookingId,
          preview,
          scenario: effectiveScenario ?? undefined,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        session?: ActiveSessionView;
        reason?: string;
        code?: string;
      };
      if (!response.ok || !payload.session) {
        setError(payload.reason ?? "تعذّر بدء الجلسة. يبقى العرض المحلي 3D متاحًا.");
        setSelected("local_3d");
        return;
      }
      activeSessionRef.current = payload.session;
      setData((prev) => (prev ? { ...prev, activeSession: payload.session! } : prev));
      setSelected(payload.session.mode);
      setNotice(
        payload.session.simulated
          ? "بدأت جلسة Anam تجريبية (محاكاة — لا اتصال خارجي ولا صرف ولا إرسال بيانات قضية)."
          : "بدأت جلسة Anam المقيدة.",
      );
    } catch {
      setError("تعذّر بدء الجلسة الآن. يبقى العرض المحلي 3D متاحًا.");
      setSelected("local_3d");
    } finally {
      setBusy(false);
    }
  };

  const activeSession = data?.activeSession ?? null;
  const remainingSeconds = activeSession
    ? Math.max(0, Math.ceil((Date.parse(activeSession.expiresAt) - nowMs) / 1000))
    : 0;
  const selectedOption = data?.options.find((item) => item.id === selected) ?? null;

  return (
    <section
      aria-label="خيارات العرض الرقمي ومزوّد Anam"
      className="space-y-3 rounded-2xl border border-slate-300 bg-slate-50 p-4 text-slate-950"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-black">خيارات العرض الرقمي (مسار مستقل عن المقابلة الكتابية)</h3>
          <p className="text-xs text-slate-700">
            {data?.humanVsDigitalNotice ??
              "المقابلة الكتابية تجري مع المراجع البشري المعيّن فقط. العرض الرقمي مستقل ولا يرسل بيانات قضية أو تسجيلات أو أسماء حقيقية لأي مزوّد."}
          </p>
        </div>
        <span
          role="status"
          className={
            "rounded-full px-3 py-1 text-xs font-bold " +
            (activeSession ? "bg-teal-100 text-teal-950" : "bg-slate-200 text-slate-900")
          }
        >
          {activeSession
            ? `الوضع النشط: ${activeSession.mode === "anam_paid" ? "Anam مدفوع (محاكاة)" : "Anam مجاني (محاكاة)"}`
            : "العرض النشط: شخصية 3D محلية — Anam غير مشغّل"}
        </span>
      </div>

      {data?.simulated && (
        <p className="rounded-lg bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-950">
          وضع فحص محاكاة معزول ({data.mockScenario}) — لا اتصال خارجي بمزوّد Anam ولا اشتراك ولا صرف.
        </p>
      )}
      {loading && <p role="status" className="text-xs text-slate-700">جارٍ التحقق من جاهزية خيارات العرض من الخادم…</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs font-bold text-red-900">{error}</p>}
      {notice && <p role="status" className="rounded-lg bg-teal-50 p-2.5 text-xs font-bold text-teal-950">{notice}</p>}

      {data && (
        <div className="grid gap-2 sm:grid-cols-3">
          {data.options.map((option) => {
            const isActive = activeSession ? activeSession.mode === option.id : option.id === "local_3d";
            const isSelected = selected === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={busy}
                aria-pressed={isSelected}
                onClick={() => {
                  setSelected(option.id);
                  setError("");
                  setNotice("");
                  if (option.id === "local_3d" && activeSession) {
                    void endSession(false);
                  }
                }}
                className={
                  cardBase +
                  " text-right " +
                  (isSelected
                    ? "border-teal-800 bg-white ring-2 ring-teal-700/30"
                    : "border-slate-300 bg-white/80 hover:bg-white")
                }
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <b className="text-xs">{option.label}</b>
                  <span
                    className={
                      "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold " +
                      (option.available ? "bg-emerald-100 text-emerald-950" : "bg-amber-100 text-amber-950")
                    }
                  >
                    {isActive ? "نشط" : option.available ? "متاح" : "غير مفعّل"}
                  </span>
                </div>
                <p className="text-xs leading-5 text-slate-700">{option.description}</p>
                {!option.available && (option.ownerReason || option.userReason) && (
                  <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[11px] leading-4 text-amber-950">
                    {option.ownerReason ?? option.userReason}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}

      {activeSession && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-800/30 bg-teal-50 p-3 text-xs">
          <div className="space-y-1">
            <p className="font-bold text-teal-950">
              جلسة {activeSession.mode === "anam_paid" ? "Anam (اشتراك قائم مؤكد)" : "Anam (المجاني فقط)"}
              {activeSession.simulated ? " · محاكاة معزولة" : ""}
            </p>
            <p className="text-teal-900">
              جلسة مقيدة قصيرة (دون إرسال بيانات قضية أو أسماء حقيقية). الوقت المتبقي: {remainingSeconds} ثانية.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void endSession(false)}
            className="min-h-11 rounded-xl bg-red-800 px-4 py-2 font-bold text-white disabled:opacity-50"
          >
            إنهاء الجلسة والعودة إلى 3D
          </button>
        </div>
      )}

      {!activeSession && selectedOption && selectedOption.isAnam && (
        <div className="space-y-2 rounded-xl border border-slate-300 bg-white p-3 text-xs">
          {selectedOption.available ? (
            <>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 accent-teal-800"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                <span>
                  أوافق صراحةً على بدء جلسة الصوت/الفيديو التمثيلية المقيدة بمدة {selectedOption.maxSessionSeconds} ثانية
                  دون إرسال أي بيانات قضية أو تسجيلات أو أسماء حقيقية، مع إمكانية الإنهاء في أي لحظة.
                </span>
              </label>
              <button
                type="button"
                disabled={!consent || busy}
                onClick={() => void startSession(selectedOption.id as "anam_free" | "anam_paid")}
                className="min-h-11 rounded-xl bg-teal-800 px-4 py-2 font-bold text-white disabled:opacity-50"
              >
                {busy ? "جارٍ البدء…" : "بدء جلسة الصوت/الفيديو التجريبية"}
              </button>
            </>
          ) : (
            <p className="font-bold text-amber-950">
              هذا الخيار غير مفعّل حاليًا ولن يتم التحويل التلقائي إلى أي باقة مدفوعة. يمكنك المتابعة بشخصية 3D المحلية.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
