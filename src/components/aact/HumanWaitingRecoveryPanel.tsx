'use client'

import { useRef, useState } from 'react'

// Confined admin surface for the documented human-waiting recovery
// (seq2142): dry-run preview with the blocker list first, then an explicit
// reason + human-choice confirmation. No manual API use is expected; the
// execute button stays disabled until an eligible dry-run for the same
// admission id is on screen.
//
// seq2188/2189 (king blockers): a response is only trusted when it is
// bound to the exact target admission, the previewed enrollment, and the
// official Enrollment.admissionId link (FK). Broken JSON, eligible=false,
// a wrong FK, or a mismatched enrollment/admission is never shown as
// success. Starting any call clears the previous preview/message, inputs
// lock while a call is in flight, a synchronous ref blocks double-submit,
// and an unknown execute outcome is verified by a dry-run of the SAME
// admission instead of leaving a stale eligible preview executable.
export type HumanWaitingDryRun = {
  eligible: boolean
  issues: string[]
  paymentIdsPreserved: string[]
  semesterStatesPreserved: unknown[]
  semesterDecisionsPreserved: unknown[]
  admissionId: string
  enrollmentId: string
  admissionEnrollmentLink: string | null
  alreadyWaiting: boolean
  actualCompleted: boolean
  enrollmentStatus: string
}

const WAITING_STATUS = 'WAITING_HUMAN_COHORT'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

// Validate a dry-run body against the requested target. Returns null for
// any shape that cannot be trusted (broken/missing fields, wrong target,
// eligible with issues, eligible with a foreign FK link, or an
// already-waiting claim without the exact official link).
export function parseHumanWaitingDryRun(data: unknown, targetAdmissionId: string): HumanWaitingDryRun | null {
  if (!isRecord(data)) return null
  if (data.ok !== true || data.dryRun !== true) return null
  if (data.admissionId !== targetAdmissionId) return null
  if (!isNonEmptyString(data.enrollmentId)) return null
  if (typeof data.eligible !== 'boolean') return null
  if (!isStringArray(data.issues)) return null
  if (!isStringArray(data.paymentIdsPreserved)) return null
  if (!Array.isArray(data.semesterStatesPreserved)) return null
  if (!Array.isArray(data.semesterDecisionsPreserved)) return null
  if (data.admissionEnrollmentLink !== null && !isNonEmptyString(data.admissionEnrollmentLink)) return null
  if (typeof data.alreadyWaiting !== 'boolean') return null
  if (typeof data.actualCompleted !== 'boolean') return null
  if (!isNonEmptyString(data.enrollmentStatus)) return null
  const link = data.admissionEnrollmentLink as string | null
  if (data.eligible && data.issues.length > 0) return null
  if (data.eligible && link !== null && link !== targetAdmissionId) return null
  // Raw waiting status alone is a partial state, not completion (seq2210):
  // it must agree with the raw status, while actualCompleted additionally
  // requires eligible + exact FK + target. A partial row stays executable.
  if (data.alreadyWaiting !== (data.enrollmentStatus === WAITING_STATUS)) return null
  if (data.actualCompleted && (!data.eligible || !data.alreadyWaiting || link !== targetAdmissionId)) return null
  return {
    eligible: data.eligible,
    issues: data.issues,
    paymentIdsPreserved: data.paymentIdsPreserved,
    semesterStatesPreserved: data.semesterStatesPreserved,
    semesterDecisionsPreserved: data.semesterDecisionsPreserved,
    admissionId: targetAdmissionId,
    enrollmentId: data.enrollmentId,
    admissionEnrollmentLink: link,
    alreadyWaiting: data.alreadyWaiting,
    actualCompleted: data.actualCompleted,
    enrollmentStatus: data.enrollmentStatus,
  }
}

// Validate an execute body: confirmed success only when it names the same
// admission and the exact enrollment from the eligible preview, carries a
// boolean alreadyRecovered, and is not a dry-run / eligible=false shape.
export function parseHumanWaitingExecute(
  data: unknown,
  targetAdmissionId: string,
  expectedEnrollmentId: string,
): { alreadyRecovered: boolean } | null {
  if (!isRecord(data)) return null
  if (data.ok !== true) return null
  if (data.dryRun === true) return null
  if ('eligible' in data && data.eligible !== true) return null
  if (data.admissionId !== targetAdmissionId) return null
  if (!isNonEmptyString(expectedEnrollmentId) || data.enrollmentId !== expectedEnrollmentId) return null
  if (typeof data.alreadyRecovered !== 'boolean') return null
  return { alreadyRecovered: data.alreadyRecovered }
}

// A definitive server refusal: parseable body with a human error string.
// Anything else on a non-OK execute (proxy HTML, broken JSON) is an
// unknown outcome, not proof that nothing changed.
export function parseHumanWaitingError(data: unknown): { error: string; issues: string[] } | null {
  if (!isRecord(data) || !isNonEmptyString(data.error)) return null
  if (data.issues !== undefined && !isStringArray(data.issues)) return null
  return { error: data.error, issues: (data.issues as string[] | undefined) ?? [] }
}

// seq2428: when cohort launch races recovery, the record DID change —
// by the launch, legitimately. The screen must say the cohort launched
// and recovery no longer applies, never a raw code or "nothing changed".
const LAUNCHED_ISSUES = new Set(['COHORT_ALREADY_LAUNCHED', 'WAITING_ALREADY_ACTIVATED', 'WAITING_ALREADY_RELEASED'])
export function humanWaitingLaunched(issues: string[]): boolean {
  return issues.some((issue) => LAUNCHED_ISSUES.has(issue))
}
export function humanWaitingIssueMessage(issue: string): string {
  if (LAUNCHED_ISSUES.has(issue)) {
    return 'أُطلقت دفعة المحاضر البشري رسميًا، فأصبح تفعيل الطالب شرعيًا ولم يعد الإرجاع للانتظار ينطبق عليه.'
  }
  if (issue.includes('_SEMESTER_DECISION_EXISTS')) {
    return 'يوجد قرار فصل سابق؛ الإرجاع الآلي لحالات NONE فقط ويحتاج مراجعة خاصة'
  }
  return issue
}
export const HUMAN_WAITING_LAUNCHED_MESSAGE =
  'أُطلقت دفعة المحاضر البشري أثناء المعالجة، فأصبح تفعيل الطالب شرعيًا؛ لم يُرجع للانتظار ولا حاجة لأي تنفيذ.'

type PostResult = { ok: boolean; parsed: boolean; data: unknown }

async function postRecovery(targetAdmissionId: string, reason: string, dry: boolean, expectedEnrollmentId?: string): Promise<PostResult> {
  const res = await fetch('/api/admin/enrollments/human-waiting-recovery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      admissionId: targetAdmissionId,
      reason,
      confirmHumanChoice: true,
      dryRun: dry,
      ...(dry ? {} : { expectedEnrollmentId }),
    }),
  })
  let data: unknown = null
  let parsed = true
  try {
    data = await res.json()
  } catch {
    parsed = false
  }
  return { ok: res.ok, parsed, data }
}

export function HumanWaitingRecoveryPanel() {
  const [admissionId, setAdmissionId] = useState('')
  const [reason, setReason] = useState('')
  const [confirmHumanChoice, setConfirmHumanChoice] = useState(false)
  const [dryRun, setDryRun] = useState<HumanWaitingDryRun | null>(null)
  const [dryRunFor, setDryRunFor] = useState('')
  const [dryRunReason, setDryRunReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  // Synchronous in-flight guard: state alone cannot stop a second click
  // landing before React re-renders the disabled button.
  const busyRef = useRef(false)

  function clearPreview() {
    setDryRun(null)
    setDryRunFor('')
    setDryRunReason('')
  }
  function bindPreview(preview: HumanWaitingDryRun, target: string, reasonSnapshot: string) {
    setDryRun(preview)
    setDryRunFor(target)
    setDryRunReason(reasonSnapshot)
  }

  // Unknown execute outcome: the request may have committed before the
  // reply was lost or corrupted. Verify with a dry-run of the SAME
  // admission and only claim success when that preview proves the same
  // enrollment is already waiting under the exact official FK link.
  async function verifyUnknownOutcome(target: string, reasonSnapshot: string, expectedEnrollmentId: string) {
    clearPreview()
    try {
      const res = await postRecovery(target, reasonSnapshot, true)
      const preview = res.ok && res.parsed ? parseHumanWaitingDryRun(res.data, target) : null
      if (preview && preview.enrollmentId === expectedEnrollmentId && preview.actualCompleted && preview.eligible && preview.admissionEnrollmentLink === target) {
        setMessage('انقطع الرد، وبمعاينة نفس المعرف تبيّن أن الطالب أصبح بانتظار الدفعة؛ لم يتكرر أي أثر.')
        return
      }
      if (preview && preview.enrollmentId === expectedEnrollmentId && !preview.actualCompleted) {
        bindPreview(preview, target, reasonSnapshot)
        setMessage(humanWaitingLaunched(preview.issues)
          ? HUMAN_WAITING_LAUNCHED_MESSAGE
          : 'انقطع الرد، وبمعاينة نفس المعرف تبيّن أن التنفيذ لم يقع؛ راجع المعاينة قبل أي محاولة جديدة.')
        return
      }
    } catch {
      // Fall through to the explicit unknown message below.
    }
    clearPreview()
    setMessage('انقطع الرد وتعذرت معاينة نفس المعرف؛ النتيجة مجهولة، لا تعيد التنفيذ قبل التحقق.')
  }

  async function call(dry: boolean) {
    if (busyRef.current) return
    const target = admissionId.trim()
    const reasonSnapshot = reason.trim()
    if (!target || reasonSnapshot.length < 8 || !confirmHumanChoice) return
    const previewSnapshot = dryRun
    if (!dry && (!previewSnapshot || previewSnapshot.eligible !== true || previewSnapshot.actualCompleted
      || dryRunFor !== target || dryRunReason !== reasonSnapshot
      || previewSnapshot.admissionId !== target || !previewSnapshot.enrollmentId
      || (previewSnapshot.admissionEnrollmentLink !== null
        && previewSnapshot.admissionEnrollmentLink !== target))) return
    const expectedEnrollmentId = previewSnapshot?.enrollmentId ?? ''
    busyRef.current = true
    setBusy(true)
    // Clear stale state at start: a failed re-preview (or a failed /
    // unknown execute) must never leave an old eligible preview on
    // screen or executable, and an old message must not describe the
    // new attempt.
    setMessage('')
    clearPreview()
    try {
      const res = await postRecovery(target, reasonSnapshot, dry, expectedEnrollmentId)
      if (!res.ok) {
        const refusal = res.parsed ? parseHumanWaitingError(res.data) : null
        if (!refusal && !dry) {
          await verifyUnknownOutcome(target, reasonSnapshot, expectedEnrollmentId)
          return
        }
        setMessage(refusal && humanWaitingLaunched(refusal.issues)
          ? HUMAN_WAITING_LAUNCHED_MESSAGE
          : refusal?.error || 'تعذر التنفيذ؛ لم يتغير أي سجل')
        if (refusal && refusal.issues.length > 0) {
          bindPreview({
            eligible: false,
            issues: refusal.issues,
            paymentIdsPreserved: [],
            semesterStatesPreserved: [],
            semesterDecisionsPreserved: [],
            admissionId: target,
            enrollmentId: expectedEnrollmentId,
            admissionEnrollmentLink: null,
            alreadyWaiting: false,
            actualCompleted: false,
            enrollmentStatus: 'UNKNOWN',
          }, target, reasonSnapshot)
        }
        return
      }
      if (dry) {
        const preview = res.parsed ? parseHumanWaitingDryRun(res.data, target) : null
        if (!preview) {
          setMessage('وصل رد معاينة غير صالح أو غير مرتبط بهذا المعرف؛ لم يتغير أي سجل، أعد المعاينة.')
          return
        }
        bindPreview(preview, target, reasonSnapshot)
        setMessage(preview.actualCompleted
          ? 'الطالب أصلًا بانتظار الدفعة مكتملًا؛ لا حاجة لأي تنفيذ.'
          : humanWaitingLaunched(preview.issues)
            ? HUMAN_WAITING_LAUNCHED_MESSAGE
            : preview.eligible
              ? 'المعاينة سليمة: لا موانع، والدفعات والصفوف محفوظة كما هي.'
              : 'المعاينة أظهرت موانع؛ لا تنفيذ.')
        return
      }
      const confirmed = res.parsed
        ? parseHumanWaitingExecute(res.data, target, expectedEnrollmentId)
        : null
      if (!confirmed) {
        // 200 with broken JSON / eligible=false / wrong target or
        // enrollment is not success; it is an unknown outcome.
        await verifyUnknownOutcome(target, reasonSnapshot, expectedEnrollmentId)
        return
      }
      setMessage(confirmed.alreadyRecovered
        ? 'الطالب أصلًا بانتظار الدفعة؛ لم يتكرر أي أثر.'
        : 'تم إرجاع الطالب لانتظار دفعة المحاضر البشري، ومدة الدراسة لم تبدأ.')
    } catch {
      if (dry) {
        setMessage('تعذر الاتصال بالمعاينة؛ لم يتغير أي سجل')
      } else {
        await verifyUnknownOutcome(target, reasonSnapshot, expectedEnrollmentId)
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const target = admissionId.trim()
  const canPreview = target.length > 0 && reason.trim().length >= 8 && confirmHumanChoice && !busy
  const canExecute = canPreview && dryRun?.eligible === true && !dryRun.actualCompleted
    && dryRunFor === target && dryRunReason === reason.trim()
    && dryRun.admissionId === target && dryRun.enrollmentId.length > 0
    && (dryRun.admissionEnrollmentLink === null || dryRun.admissionEnrollmentLink === target)

  return (
    <section dir="rtl" aria-busy={busy} className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-right">
      <h3 className="text-sm font-black text-[#0f2b46]">إرجاع طالب بشري فُعّل خطأ إلى انتظار الدفعة</h3>
      <p className="mt-1 text-xs leading-6 text-slate-600">
        معاينة جافة أولًا بلا أي تغيير، تظهر الموانع والدفعات والصفوف المحفوظة. التنفيذ لا يحذف أي صف ولا يمس الدفعات،
        ومدة الدراسة تبدأ فقط عند إطلاق الدفعة رسميًا.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input
          value={admissionId}
          disabled={busy}
          onChange={(e) => { setAdmissionId(e.target.value); clearPreview(); setMessage('') }}
          placeholder="معرف طلب الالتحاق"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-50"
        />
        <input
          value={reason}
          disabled={busy}
          onChange={(e) => { setReason(e.target.value); clearPreview() }}
          placeholder="سبب الإرجاع الموثق (٨ أحرف على الأقل)"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm disabled:opacity-50"
        />
      </div>
      <label className="mt-3 flex items-start gap-2 text-xs leading-6 text-slate-700">
        <input
          type="checkbox"
          checked={confirmHumanChoice}
          disabled={busy}
          onChange={(e) => { setConfirmHumanChoice(e.target.checked); clearPreview() }}
          className="mt-1 disabled:opacity-50"
        />
        أؤكد أن الطالب اختار الدراسة بمحاضر بشري، وأن التفعيل الحالي حدث قبل تجهيز الدفعة.
      </label>
      {dryRun && (
        <div className="mt-3 rounded-xl bg-white p-3 text-xs leading-6 text-slate-700">
          {dryRun.eligible ? (
            <p>لا موانع. دفعات محفوظة: {dryRun.paymentIdsPreserved.length}، حالات فصول محفوظة: {dryRun.semesterStatesPreserved.length}، قرارات محفوظة: {dryRun.semesterDecisionsPreserved.length}.</p>
          ) : (
            <>
              <p className="font-bold text-red-700">الموانع:</p>
              <ul className="list-disc pr-5">
                {dryRun.issues.map((issue) => (
                  <li key={issue}>{humanWaitingIssueMessage(issue)}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {message && <p className="mt-3 text-xs font-bold text-[#0f2b46]">{message}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!canPreview} onClick={() => call(true)}
          className="rounded-xl bg-[#0f2b46] px-4 py-2 text-xs font-black text-white disabled:opacity-40">
          معاينة جافة بلا تغيير
        </button>
        <button type="button" disabled={!canExecute} onClick={() => call(false)}
          className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-black text-white disabled:opacity-40">
          تنفيذ الإرجاع للانتظار
        </button>
      </div>
    </section>
  )
}
