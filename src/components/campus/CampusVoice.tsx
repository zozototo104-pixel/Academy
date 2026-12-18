"use client";

import { useEffect, useRef, useState } from "react";
import { campusLocalDictation } from "./campus-speech";

interface Dictation {
  lang: string;
  processLocally?: boolean;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  abort(): void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
}

type Recognizer = {
  new(): Dictation;
  available?(options: { langs: string[]; processLocally: true }): Promise<string>;
};

function recognition() {
  const browser = window as Window & { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

type Props = { onText: (text: string) => void; answer: string; disabled: boolean };

export default function CampusVoice({ onText, answer, disabled }: Props) {
  const cancel = useRef<(() => void) | null>(null);
  const [mode, setMode] = useState<"idle" | "checking" | "dictating" | "reading">("idle");
  const [message, setMessage] = useState("");

  useEffect(() => {
    const stop = () => cancel.current?.();
    const checkVisibility = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", checkVisibility);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", checkVisibility);
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [answer, disabled]);

  async function dictate() {
    if (disabled || cancel.current) return;
    const stopChecking = () => {
      if (cancel.current !== stopChecking) return;
      cancel.current = null;
      setMode("idle");
    };
    cancel.current = stopChecking;
    setMessage("");
    setMode("checking");
    const mic = await campusLocalDictation(recognition());
    if (cancel.current !== stopChecking) return;
    if (!mic || document.hidden) {
      stopChecking();
      setMessage("الإملاء العربي المحلي غير متاح على هذا الجهاز. يمكنك كتابة سؤالك.");
      return;
    }
    try {
      mic.continuous = false;
      mic.interimResults = false;
      const stop = () => {
        if (cancel.current !== stop) return;
        cancel.current = null;
        setMode("idle");
        try { mic.abort(); } catch { /* already stopped */ }
      };
      cancel.current = stop;
      mic.onresult = event => {
        if (cancel.current !== stop) return;
        const text = event.results[0]?.[0]?.transcript.trim();
        stop();
        if (text) onText(text);
        setMessage(text ? "راجع النص قبل إرساله." : "لم ألتقط الكلام. جرّب مجددًا أو اكتب سؤالك.");
      };
      mic.onerror = event => {
        if (cancel.current !== stop) return;
        stop();
        setMessage(event.error === "not-allowed" ? "لم يُسمح باستخدام الميكروفون." : "تعذّر الإملاء. يمكنك كتابة سؤالك.");
      };
      mic.onend = () => {
        if (cancel.current !== stop) return;
        stop();
        setMessage("لم ألتقط الكلام. جرّب مجددًا أو اكتب سؤالك.");
      };
      setMessage("");
      setMode("dictating");
      mic.start();
    } catch {
      cancel.current?.();
      setMessage("تعذّر تشغيل الميكروفون. يمكنك كتابة سؤالك.");
    }
  }

  function readAnswer() {
    if (disabled || cancel.current) return;
    try {
      const synth = window.speechSynthesis;
      // Never hand personal answers to a network voice.
      const voice = synth?.getVoices().find(v => v.localService && /^ar(-|$)/i.test(v.lang));
      if (!voice) {
        setMessage("لا يتوفر صوت عربي محلي حاليًا. يمكنك قراءة الرد المكتوب.");
        return;
      }
      if (synth.speaking || synth.pending) {
        setMessage("انتظر انتهاء القراءة الحالية ثم حاول مجددًا.");
        return;
      }
      const speech = new SpeechSynthesisUtterance(answer);
      speech.lang = voice.lang;
      speech.voice = voice;
      const stop = () => {
        if (cancel.current !== stop) return;
        cancel.current = null;
        setMode("idle");
        synth.cancel();
      };
      cancel.current = stop;
      speech.onend = speech.onerror = (event: SpeechSynthesisEvent) => {
        if (cancel.current !== stop) return;
        cancel.current = null;
        setMode("idle");
        if (event.type === "error") setMessage("تعذّرت قراءة الرد صوتيًا.");
      };
      setMessage("");
      setMode("reading");
      synth.speak(speech);
    } catch {
      cancel.current?.();
      setMessage("تعذّرت قراءة الرد صوتيًا.");
    }
  }

  const style = "rounded-full border border-white/25 px-3 py-2 text-xs font-bold hover:bg-white/10 disabled:opacity-50";
  return (
    <div className="my-2 flex flex-wrap items-center gap-2 text-white">
      {mode === "idle" ? (
        <>
          <button type="button" className={style} disabled={disabled} onClick={() => void dictate()}>إملاء السؤال</button>
          {answer.trim() && <button type="button" className={style} disabled={disabled} onClick={readAnswer}>استمع للرد</button>}
        </>
      ) : (
        <button type="button" className={style} onClick={() => cancel.current?.()}>
          {mode === "checking" || mode === "dictating" ? "إلغاء الإملاء" : "إيقاف القراءة"}
        </button>
      )}
      <span className="text-xs text-amber-100" role="status">
        {mode === "checking" ? "أتحقق من دعم الإملاء المحلي…" : mode === "dictating" ? "الميكروفون يعمل محليًا الآن" : mode === "reading" ? "تجري قراءة الرد" : message}
      </span>
    </div>
  );
}
