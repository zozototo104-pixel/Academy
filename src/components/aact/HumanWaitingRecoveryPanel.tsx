'use client'

import { useState } from 'react'

// Confined admin surface for the documented human-waiting recovery
// (seq2142): dry-run preview with the blocker list first, then an explicit
// reason + human-choice confirmation. No manual API use is expected; the
// execute button stays disabled until an eligible dry-run for the same
// admission id is on screen.
type DryRun = {
  eligible: boolean
  issues: string[]
  paymentIdsPreserved: string[]
  semesterStatesPreserved: unknown[]
  semesterDecisionsPreserved: unknown[]
  alreadyWaiting?: boolean
  enrollmentStatus?: string
}

export function HumanWaitingRecoveryPanel() {
  const [admissionId, setAdmissionId] = useState('')
  const [reason, setReason] = useState('')
  const [confirmHumanChoice, setConfirmHumanChoice] = useState(false)
  const [dryRun, setDryRun] = useState<DryRun | null>(null)
  const [dryRunFor, setDryRunFor] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function call(dry: boolean) {
    setBusy(true)
    setMessage('')
    try {
      const res = await fetch('/api/admin/enrollments/human-waiting-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          admissionId: admissionId.trim(),
          reason: reason.trim(),
          confirmHumanChoice: true,
          dryRun: dry,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setMessage(data.error || 'تعذر التنفيذ؛ لم يتغير أي سجل')
        if (Array.isArray(data.issues)) {
          setDryRun({ eligible: false, issues: data.issues, paymentIdsPreserved: [], semesterStatesPreserved: [], semesterDecisionsPreserved: [] })
          setDryRunFor(admissionId.trim())
        }
        return
      }
      if (dry) {
        setDryRun(data)
        setDryRunFor(admissionId.trim())
        setMessage(data.eligible ? 'المعاينة سليمة: لا موانع، والدفعات والصفوف محفوظة كما هي.' : 'المعاينة أظهرت موانع؛ لا تنفيذ.')
      } else {
        setMessage(data.alreadyRecovered ? 'الطالب أصلًا بانتظار الدفعة؛ لم يتكرر أي أثر.' : 'تم إرجاع الطالب لانتظار دفعة المحاضر البشري، ومدة الدراسة لم تبدأ.')
        setDryRun(null)
        setDryRunFor('')
      }
    } catch {
      // Unknown outcome: the request may have committed before the reply was
      // lost. Inspect the SAME admission id with a dry-run instead of
      // claiming nothing changed or blindly retrying the execution.
      if (!dry) {
        try {
          const res = await fetch('/api/admin/enrollments/human-waiting-recovery', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ admissionId: admissionId.trim(), reason: reason.trim(), confirmHumanChoice: true, dryRun: true }),
          })
          const data = await res.json().catch(() => ({}))
          if (res.ok && data.alreadyWaiting) {
            setMessage('انقطع الرد، وبمعاينة نفس المعرف تبيّن أن الطالب أصبح بانتظار الدفعة؛ لم يتكرر أي أثر.')
            setDryRun(null); setDryRunFor('')
          } else if (res.ok) {
            setDryRun(data); setDryRunFor(admissionId.trim())
            setMessage('انقطع الرد، وبمعاينة نفس المعرف تبيّن أن التنفيذ لم يقع؛ راجع المعاينة قبل أي محاولة جديدة.')
          } else {
            setMessage('انقطع الرد وتعذرت معاينة نفس المعرف؛ النتيجة مجهولة، لا تعيد التنفيذ قبل التحقق.')
          }
        } catch {
          setMessage('انقطع الرد وتعذرت معاينة نفس المعرف؛ النتيجة مجهولة، لا تعيد التنفيذ قبل التحقق.')
        }
      } else {
        setMessage('تعذر الاتصال بالمعاينة؛ لم يتغير أي سجل')
      }
    } finally {
      setBusy(false)
    }
  }

  const canPreview = admissionId.trim().length > 0 && reason.trim().length >= 8 && confirmHumanChoice && !busy
  const canExecute = canPreview && dryRun?.eligible === true && dryRunFor === admissionId.trim()

  return (
    <section dir="rtl" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-right">
      <h3 className="text-sm font-black text-[#0f2b46]">إرجاع طالب بشري فُعّل خطأ إلى انتظار الدفعة</h3>
      <p className="mt-1 text-xs leading-6 text-slate-600">
        معاينة جافة أولًا بلا أي تغيير، تظهر الموانع والدفعات والصفوف المحفوظة. التنفيذ لا يحذف أي صف ولا يمس الدفعات،
        ومدة الدراسة تبدأ فقط عند إطلاق الدفعة رسميًا.
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input
          value={admissionId}
          onChange={(e) => { setAdmissionId(e.target.value); setDryRun(null) }}
          placeholder="معرف طلب الالتحاق"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
        />
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="سبب الإرجاع الموثق (٨ أحرف على الأقل)"
          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
        />
      </div>
      <label className="mt-3 flex items-start gap-2 text-xs leading-6 text-slate-700">
        <input type="checkbox" checked={confirmHumanChoice} onChange={(e) => setConfirmHumanChoice(e.target.checked)} className="mt-1" />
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
                  <li key={issue}>
                    {issue.includes('_SEMESTER_DECISION_EXISTS')
                      ? 'يوجد قرار فصل سابق؛ الإرجاع الآلي لحالات NONE فقط ويحتاج مراجعة خاصة'
                      : issue}
                  </li>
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
