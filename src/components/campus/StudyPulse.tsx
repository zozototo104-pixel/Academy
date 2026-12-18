"use client";
import { useEffect } from "react";

// Mounted once in the root layout: while a student works on ordinary
// platform pages (unit/assignment/exam/reading) this pulses the study hall
// so they appear seated there without opening the campus. The server
// classifies the page and quietly rejects non-students and non-study pages;
// closing the tab or going idle lets the figure expire within ~35 seconds.
export default function StudyPulse() {
  useEffect(() => {
    if (!globalThis.crypto?.randomUUID) return;
    const tab = crypto.randomUUID();
    const send = (action: string) => {
      if (document.hidden && action === "pulse") return;
      void fetch("/api/campus/study", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        keepalive: action === "leave",
        body: JSON.stringify({
          tab,
          action,
          pathname: location.pathname,
          search: location.search,
          title: document.title,
        }),
      }).catch(() => null);
    };
    const ping = () => send("pulse");
    const leave = () => send("leave");
    ping();
    const timer = setInterval(ping, 15000);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", ping);
      leave();
    };
  }, []);
  return null;
}
