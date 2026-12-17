"use client";

import { useEffect, useRef, useState } from "react";

interface Dictation {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  abort(): void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
}

type Recognizer = new () => Dictation;

function recognition() {
  const browser = window as Window & { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

type Props = { onText: (text: string) => void; answer: string; disabled: boolean };

export default function CampusVoice({ onText, answer, disabled }: Props) {
  const cancel = useRef<(() => void) | null>(null);
  const [mode, setMode] = useState<"idle" | "dictating" | "reading">("idle");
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

  function dictate() {
    const Recognize = recognition();
    if (!Recognize) {
      setMessage("الإملاء غير متاح في هذا المتصفح. يمكنك كتابة سؤالك.");
      return;
    }
    if (!window.confirm("قد يرسل متصفحك صوتك إلى خدمة خارجية لتحويله إلى نص. لا تذكر بيانات شخصية أو مالية. ستراجع النص قبل إرساله. هل تسمح ببدء الإملاء؟")) return;

    try {
      const mic = new Recognize();
      mic.lang = "ar-SA";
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
          <button type="button" className={style} disabled={disabled} onClick={dictate}>إملاء السؤال</button>
          {answer.trim() && <button type="button" className={style} disabled={disabled} onClick={readAnswer}>استمع للرد</button>}
        </>
      ) : (
        <button type="button" className={style} onClick={() => cancel.current?.()}>
          {mode === "dictating" ? "إلغاء الإملاء" : "إيقاف القراءة"}
        </button>
      )}
      <span className="text-xs text-amber-100" role="status">
        {mode === "dictating" ? "الميكروفون يعمل الآن" : mode === "reading" ? "تجري قراءة الرد" : message}
      </span>
    </div>
  );
}
