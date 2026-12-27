"use client";
import { unitSection } from "@/lib/reading-mark";
import { StudySave, type SavedWork } from "@/components/aact/StudySave";
import { useEffect, useRef, useState } from "react";
import StudyPulse from "./StudyPulse";
import ProgramPdf from "./ProgramPdf";
import {
  StudyBookSpread,
  StudySeatStage,
  type StudyBookSection,
  type StudyBookSource,
} from "./StudyBookSpread";
import { api } from "@/lib/store";

type Source = StudyBookSource;
type UnitData = {
  books?: Source[];
  bookmark?: SavedWork;
  archiveMode?: string | null;
  program: { id: string };
  unit: { id: string; title: string; content: StudyBookSection[] };
};

const control =
  "min-h-11 rounded-xl bg-teal-800 px-3 text-sm font-bold text-white disabled:opacity-50";

// A private close-up, independent of the live roster. Only StudyPulse publishes activity.
export function ReadingDesk({
  reading,
  turn,
  lecture = false,
}: {
  reading: boolean;
  turn: number;
  lecture?: boolean;
}) {
  return <StudySeatStage reading={reading} turn={turn} lecture={lecture} />;
}

export function StudyBook(props: Parameters<typeof UnitReader>[0]) {
  return <UnitReader key={JSON.stringify([props.programId, props.id])} {...props} />;
}

function UnitReader({
  programId,
  id,
  close,
  full,
  onTurn,
  onProgressSaved,
  closeLabel = "العودة للخطة",
}: {
  onTurn: (delta: number) => void;
  onProgressSaved?:()=>void;
  programId: string;
  id: string;
  close: () => void;
  full?: () => void;
  closeLabel?: string;
}) {
  const [source, select] = useState<Source>();
  const [data, set] = useState<UnitData>();
  const [error, report] = useState("");
  const [zoom, resize] = useState(18);
  const [query, search] = useState("");
  const submitting = useRef(false);
  const [page, turn] = useState(0);
  const [saving, busy] = useState(false);
  const [saved, done] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    void api<UnitData>(
      "/api/unit?id=" + encodeURIComponent(id) + "&bookmark=1",
      { signal: abort.signal },
    )
      .then((value) => {
        if (abort.signal.aborted) return;
        if (
          value.program.id !== programId ||
          value.unit.id !== id ||
          value.archiveMode
        ) {
          set(undefined);
          return report("تغيّرت إتاحة الوحدة لهذا البرنامج. ارجع لتحديث خطتك.");
        }
        turn(unitSection(value.bookmark?.value, value.unit.content.length));
        set(value);
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          set(undefined);
          report(e.message || "تعذّر فتح الوحدة.");
        }
      });
    return () => abort.abort();
  }, [id, programId]);

  const files = data?.books?.filter((b) => b.hasFile) ?? [];
  const original = files.find((b) => b.isUnitSource);
  const others = files.filter((b) => !b.isUnitSource);
  const pages = data?.unit.content ?? [];

  function flip(delta: number) {
    if (!pages[page] || page + delta < 0 || page + delta >= pages.length) return;
    turn(page + delta);
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onTurn(Math.sign(delta));
    }
  }

  function jumpTo(targetIndex: number) {
    if (targetIndex < 0 || targetIndex >= pages.length || targetIndex === page) return;
    const delta = Math.sign(targetIndex - page);
    turn(targetIndex);
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onTurn(delta);
    }
  }

  async function complete() {
    if (!data || submitting.current || saved) return;
    submitting.current = true;
    busy(true);
    report("");
    setNotice("");
    try {
      const res = await fetch("/api/progress", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ programId, unitId: id }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error || "تعذّر حفظ الإكمال.");
      }
      done(true);
      setNotice("تم حفظ إكمال الوحدة في سجلك الرسمي.");
      onProgressSaved?.();
    } catch (e) {
      try {
        const official = await api<{
          completedUnits?: string[];
          units?: { id: string; completed?: boolean }[];
        }>("/api/progress?programId=" + encodeURIComponent(programId));
        if (
          official.completedUnits?.includes(id) ||
          official.units?.some((u) => u.id === id && u.completed === true)
        ) {
          done(true);
          setNotice("تبيّن بعد التحقق من السجل الرسمي أن إكمال الوحدة محفوظ بالفعل.");
          onProgressSaved?.();
          return;
        }
      } catch {
        /* keep original save error below */
      }
      report(e instanceof Error ? e.message : "تعذّر حفظ الإكمال.");
    } finally {
      submitting.current = false;
      busy(false);
    }
  }

  const bookmarkSlot = data?.bookmark ? (
    <StudySave
      key={data.bookmark.scope}
      initial={{ ...data.bookmark, value: data.bookmark.value || "0" }}
      value={String(page)}
      target={{ url: "/api/unit?id=" + encodeURIComponent(id) }}
      label="موضع القراءة"
    />
  ) : undefined;

  return (
    <>
      {source && (
        <div className="min-w-0 space-y-2">
          <button
            type="button"
            className={control}
            onClick={() => select(undefined)}
          >
            العودة إلى نص الوحدة
          </button>
          <ProgramPdf
            key={source.id}
            id={source.id}
            title={source.title}
            onTurn={onTurn}
          >
            <StudyPulse kind="book" id={source.id} />
          </ProgramPdf>
        </div>
      )}
      <div hidden={!!source}>
        <StudyBookSpread
          unitTitle={data?.unit.title}
          pages={pages}
          page={page}
          zoom={zoom}
          query={query}
          loading={!data && !error}
          error={error}
          notice={notice}
          saving={saving}
          saved={saved}
          original={original}
          others={others}
          closeLabel={closeLabel}
          bookmarkSlot={bookmarkSlot}
          pulseSlot={!source && data ? <StudyPulse kind="unit" id={id} /> : undefined}
          onFlip={flip}
          onJump={jumpTo}
          onZoom={(next) => resize(Math.max(16, Math.min(30, next)))}
          onSearch={search}
          onSelectBook={select}
          onComplete={() => void complete()}
          onClose={close}
          onFull={full}
        />
      </div>
    </>
  );
}
