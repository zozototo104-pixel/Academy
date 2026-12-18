"use client";
import { useEffect } from "react";
import type { StudyKind } from "@/lib/campus-study";

// Mounted by the platform's own study pages (unit view, assignment
// workspace, exam screen): while the student studies there, this pulses
// the campus study hall every 15 seconds so they appear seated without
// opening the campus. Only the activity kind and id are sent — the server
// derives the student, program and title from the session and records.
// Pulses run only while the page is visible; leaving sends a leave, and
// even without it the seat expires 35 seconds after the last pulse.
// Display-only: never lecture attendance or grades.
export default function StudyPulse({ kind, id }: { kind: StudyKind; id: string }) {
  useEffect(() => {
    if (!id || !globalThis.crypto?.randomUUID) return;
    const tab = crypto.randomUUID();
    const send = (action: "pulse" | "leave") => {
      if (document.hidden && action === "pulse") return;
      void fetch("/api/campus/study", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        keepalive: true,
        body: JSON.stringify({ tab, action, kind, activityId: id }),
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
  }, [kind, id]);
  return null;
}
