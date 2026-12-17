"use client";

import { useEffect, useRef, useState } from "react";

// A slow, original pentatonic phrase. Short attacks and long exponential
// tails overlap at a low level. Nothing is downloaded or recorded.
const chords = [
  [146.83, 220, 293.66, 369.99, 440], [110, 220, 329.63, 293.66, 369.99],
  [123.47, 185, 246.94, 369.99, 293.66], [98, 196, 293.66, 329.63, 246.94],
  [146.83, 220, 369.99, 440, 329.63], [123.47, 246.94, 293.66, 369.99, 293.66],
  [98, 196, 246.94, 293.66, 369.99], [110, 220, 329.63, 246.94, 220],
];

export function CampusAmbience({ quiet }: { quiet: boolean }) {
  const control = useRef<(level: number) => void>(() => {});
  const [level, volume] = useState(22);
  const [playing, playingNow] = useState(false);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let audio: AudioContext | undefined;
    let gain: GainNode | undefined;
    let timer = 0, index = 0, next = 0, value = 22;
    let alive = true;
    const schedule = () => {
      if (!audio || !gain || audio.state !== "running") return;
      const ctx = audio, out = gain;
      if (next > ctx.currentTime + 0.7) return;
      next = Math.max(next, ctx.currentTime + 0.06);
      const start = next;
      chords[index++ % chords.length].forEach((hz, i) => {
        const osc = ctx.createOscillator(), env = ctx.createGain();
        const at = start + [0, .2, 1.6, 3.3, 5.1][i];
        osc.frequency.value = hz;
        env.gain.setValueAtTime(0.0001, at);
        env.gain.exponentialRampToValueAtTime(i < 2 ? .13 : .09, at + (i < 2 ? 1.8 : .32));
        env.gain.exponentialRampToValueAtTime(.0001, at + (i < 2 ? 10 : 5));
        osc.connect(env).connect(out);
        osc.start(at); osc.stop(at + 11);
        osc.onended = () => { osc.disconnect(); env.disconnect(); };
      });
      next += 7.5;
    };
    const start = () => {
      if (!value || document.hidden) return;
      try {
        if (!audio) {
          audio = new AudioContext();
          gain = audio.createGain();
          gain.gain.value = value / 140;
          gain.connect(audio.destination);
          timer = window.setInterval(schedule, 450);
        }
        void audio.resume().then(() => {
          if (alive && audio?.state === "running") { playingNow(true); schedule(); }
        }).catch(() => { if (alive) fail(true); });
      } catch { fail(true); }
    };
    const visible = () => {
      if (document.hidden) void audio?.suspend().catch(() => {});
      else if (audio) start();
    };
    control.current = v => {
      value = v;
      if (gain && audio) gain.gain.setTargetAtTime(v / 140, audio.currentTime, .16);
      if (v && audio && audio.state !== "running") start();
    };
    const unlock = () => { if (audio?.state !== "running") start(); };
    document.addEventListener("pointerdown", unlock);
    document.addEventListener("keydown", unlock);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("pointerdown", unlock);
      document.removeEventListener("keydown", unlock);
      document.removeEventListener("visibilitychange", visible);
      void audio?.close().catch(() => {});
    };
  }, []);
  useEffect(() => { control.current(quiet ? 0 : level); }, [level, quiet]);
  return <details className="relative text-xs text-white">
    <summary className="cursor-pointer list-none rounded-full border border-white/20 bg-[#102442] px-3 py-2" aria-label="موسيقى المقر">
      {failed ? "الصوت غير متاح" : level && playing ? "♫ موسيقى" : "♫ الصوت"}
    </summary>
    <div className="absolute right-0 bottom-10 z-50 w-44 rounded-xl bg-[#102442] p-3 shadow-xl">
      <label>هدوء المقر<input aria-label="مستوى الموسيقى" className="w-full accent-amber-300" type="range" min="0" max="100" value={level} onChange={e => volume(Number(e.target.value))} /></label>
      <button type="button" className="w-full rounded-lg bg-teal-700 p-2" onClick={() => volume(level ? 0 : 22)}>{level ? "كتم الموسيقى" : "تشغيل الموسيقى"}</button>
    </div>
  </details>;
}
