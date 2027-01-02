'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { StudentLearningWaitingRequests } from '@/components/aact/StudentLearningWaitingRequests'
import { approvedTeachingModeLabel, type TeachingMode } from '@/lib/learning-plan-policy'

type StudentCohort = {
  enrollmentId: string
  admissionId?: string | null
  programId: string
  programTitle: string
  title: string
  status: 'COLLECTING' | 'RECOMMENDED' | 'SCHEDULE_APPROVED' | 'UNDER_REVIEW' | 'WAITING' | 'WAITING_PREPARATION' | 'WAITING_CLARIFICATION' | 'SWITCHED_ACTIVATION_PENDING' | 'STARTED'
  teachingMode?: TeachingMode | null
  studyModeChoice?: string | null
  canSwitchToAiSelfStudy?: boolean
  canResumeAiActivation?: boolean
  refundBlocked?: boolean
  scheduledStartAt: string | null
  activatedAt?: string | null
  waiting?: boolean
  financiallyEligible?: boolean
}

const labels: Record<StudentCohort['status'], string> = {
  COLLECTING: 'بانتظار تنظيم الدفعة',
  RECOMMENDED: 'موعد بانتظار الاعتماد',
  SCHEDULE_APPROVED: 'موعد الدفعة معتمد',
  UNDER_REVIEW: 'قيد مراجعة الخطة',
  WAITING: 'بانتظار الدفعة',
  WAITING_PREPARATION: 'بانتظار تجهيز المسار البشري',
  WAITING_CLARIFICATION: 'بانتظار تحديد آلية الدراسة',
  SWITCHED_ACTIVATION_PENDING: 'تم التحويل للذكاء الاصطناعي — بانتظار التفعيل',
  STARTED: 'بدأت الدراسة',
}

type LegacyStudyChoice = { id: string; programId: string; programTitle: string }
type LegacyStudyMode = 'AI_SELF_STUDY' | 'HUMAN_LECTURER'
type WaitingHistoryEntry = { admissionId: string; reference: string; programTitle: string }

export function StudentLearningCohorts({ programId }: { programId?: string } = {}) {
  const [rows, setRows] = useState<StudentCohort[]>([])
  const [legacyChoices, setLegacyChoices] = useState<LegacyStudyChoice[]>([])
  const [blockedLegacyChoices, setBlockedLegacyChoices] = useState<LegacyStudyChoice[]>([])
  const [waitingHistory, setWaitingHistory] = useState<WaitingHistoryEntry[]>([])
  const [legacyTarget, setLegacyTarget] = useState<{ app: LegacyStudyChoice; mode: LegacyStudyMode } | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [switchTarget, setSwitchTarget] = useState<StudentCohort | null>(null)
  const [switchBusy, setSwitchBusy] = useState(false)
  const [switchNotice, setSwitchNotice] = useState('')
  const [switchError, setSwitchError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const result = await api<{ cohorts: StudentCohort[]; legacyStudyChoices?: LegacyStudyChoice[]; blockedLegacyStudyChoices?: LegacyStudyChoice[]; waitingRequestHistory?: WaitingHistoryEntry[] }>('/api/my/learning-cohorts')
      setRows(programId ? result.cohorts.filter(row => row.programId === programId) : result.cohorts)
      const legacy = result.legacyStudyChoices || []
      setLegacyChoices(programId ? legacy.filter(row => row.programId === programId) : legacy)
      const blockedLegacy=result.blockedLegacyStudyChoices||[]
      setBlockedLegacyChoices(programId?blockedLegacy.filter(row=>row.programId===programId):blockedLegacy)
      setWaitingHistory(programId ? [] : result.waitingRequestHistory || [])
      setFailed(false)
    } catch {
      setRows([])
      setLegacyChoices([])
      setBlockedLegacyChoices([])
      setWaitingHistory([])
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [programId])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const currentTarget = (target: StudentCohort) => rows.find(row =>
    row.enrollmentId===target.enrollmentId && row.programId===target.programId && row.admissionId===target.admissionId &&
    row.status!=='STARTED' && !row.refundBlocked && (row.canSwitchToAiSelfStudy || row.canResumeAiActivation))
  const executeSwitchOrResume = async (target: StudentCohort) => {
    if (loading || switchBusy) return
    const current=currentTarget(target)
    if (!current) {
      setSwitchError('تغيرت حالة الطلب؛ حدّث بيانات الدفعة قبل إعادة المحاولة.')
      return
    }
    const targetAdmissionId =
      current.admissionId ||
      (current.enrollmentId.startsWith('waiting:')
        ? current.enrollmentId.slice('waiting:'.length)
        : current.enrollmentId.startsWith('switched:')
          ? current.enrollmentId.slice('switched:'.length)
          : null)
    if (!targetAdmissionId) return
    setSwitchBusy(true)
    setSwitchError('')
    setSwitchNotice('')
    try {
      const res = await api<{ activated?: boolean; activationPending?: boolean; activationError?: string | null }>('/api/my/study-mode-switch', {
        method: 'POST',
        body: JSON.stringify({ admissionId: targetAdmissionId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
      })
      setSwitchTarget(null)
      if (res.activationError) {
        setSwitchError(res.activationError)
      } else {
        setSwitchNotice(
          res.activated
            ? 'تم التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي وتفعيل قيدك الدراسي بنجاح — حدّث بوابة الطالب للبدء.'
            : 'تم التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي بنجاح. سيُفعَّل تسجيلك تلقائياً فور استيفاء الرسوم الدراسية.',
        )
      }
      await load()
    } catch (err: any) {
      setSwitchError(err?.message || 'تعذر تنفيذ التحويل حالياً')
    } finally {
      setSwitchBusy(false)
    }
  }

  const confirmSwitchToAi = async () => {
    if (!switchTarget) return
    await executeSwitchOrResume(switchTarget)
  }

  const legacyTargetAvailable=!!legacyTarget&&legacyChoices.some(app=>app.id===legacyTarget.app.id&&app.programId===legacyTarget.app.programId)
  const confirmLegacyChoice = async () => {
    if (!legacyTarget || switchBusy || loading) return
    if(!legacyTargetAvailable){setSwitchError('تغيرت حالة الطلب؛ حدّث بيانات الدفعة قبل إعادة المحاولة.');return}
    const { app, mode } = legacyTarget
    setSwitchBusy(true)
    setSwitchError('')
    setSwitchNotice('')
    try {
      await api('/api/my/study-mode-switch', {
        method: 'POST',
        body: JSON.stringify({ admissionId: app.id, targetMode: mode, legacyChoice: true }),
      })
      setLegacyTarget(null)
      setSwitchNotice(mode === 'HUMAN_LECTURER'
        ? 'تم حفظ اختيار الدراسة بمحاضر بشري. رسوم الحجز والتقسيط محفوظة؛ استكمل السداد وانتظر إطلاق الدفعة.'
        : 'تم حفظ اختيار الدراسة بالذكاء الاصطناعي. رسوم الحجز والتقسيط محفوظة؛ استكمل إجراءات السداد المعتادة.')
      await load()
    } catch (err: any) {
      setSwitchError(err?.message || 'تعذر حفظ اختيار آلية الدراسة')
    } finally {
      setSwitchBusy(false)
    }
  }

  if (loading && rows.length === 0 && legacyChoices.length === 0 && blockedLegacyChoices.length === 0 && waitingHistory.length === 0)
    return programId ? <p role="status">جارٍ تحميل حالة الدفعة لهذا البرنامج…</p> : null
  if (!failed && rows.length === 0 && legacyChoices.length === 0 && blockedLegacyChoices.length === 0 && waitingHistory.length === 0 && !switchNotice && !switchError)
    return programId ? <p role="status">لا يظهر حجز أو طلب انتظار متاح لهذا البرنامج.</p> : null

  return (
    <Card className="mb-5 min-w-0 border-[#0f2b46]/10" dir="rtl">
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-black text-[#0f2b46]">دفعاتي الدراسية</h2>
          <Button variant="outline" type="button" disabled={loading} onClick={load}>تحديث</Button>
        </div>
        {failed && <p role="alert" className="text-xs text-red-700">تعذر تحميل بيانات الدفعات، أعد المحاولة.</p>}
        {switchNotice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-bold text-emerald-800">{switchNotice}</p>}
        {switchError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-700">{switchError}</p>}
        {blockedLegacyChoices.map(app => (
          <section key={app.id} className="min-w-0 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <h3 className="break-words text-sm font-black">اختيار آلية الدراسة — {app.programTitle}</h3>
            <p role="status" className="text-xs font-bold text-amber-900">يوجد طلب استرداد سارٍ لهذا البرنامج. اختيار آلية الدراسة غير متاح حاليًا؛ راجع مكتب المالية لمتابعة الطلب.</p>
          </section>
        ))}
        {legacyChoices.map(app => (
          <section key={app.id} data-testid="legacy-study-choice" className="min-w-0 space-y-3 rounded-xl border border-sky-200 bg-sky-50 p-4">
            <h3 className="break-words text-sm font-black text-[#0f2b46]">اختيار آلية الدراسة — {app.programTitle}</h3>
            <p className="text-xs leading-6 text-slate-700">أصبح البرنامج يتيح الدراسة بمحاضر بشري إلى جانب الدراسة بالذكاء الاصطناعي. اختر الآلية المناسبة لك مجانًا؛ يبقى طلب الالتحاق ورسم الحجز والمدفوعات والتقسيط والإعفاءات كما هي.</p>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              <Button type="button" variant="outline" disabled={switchBusy || loading} className="h-auto min-w-0 whitespace-normal py-3 text-right" onClick={() => { setSwitchError(''); setLegacyTarget({ app, mode: 'AI_SELF_STUDY' }) }}>متابعة الدراسة بالذكاء الاصطناعي</Button>
              <Button type="button" variant="outline" disabled={switchBusy || loading} className="h-auto min-w-0 whitespace-normal py-3 text-right" onClick={() => { setSwitchError(''); setLegacyTarget({ app, mode: 'HUMAN_LECTURER' }) }}>الدراسة بمحاضر بشري</Button>
            </div>
            <p className="text-xs leading-6 text-slate-600">الذاتي: استكمال السداد والتفعيل المعتاد. البشري: استكمال السداد ثم انتظار إطلاق الدفعة. إذا لم تختر أيًّا من الخيارين، فستستمر تلقائيًا بالدراسة بالذكاء الاصطناعي وفق النظام الحالي عند استيفاء شروط التفعيل، ولن تنتقل إلى المسار البشري. لن يبدأ التسجيل الدراسي بمجرد الاختيار.</p>
          </section>
        ))}
        {rows.map((c) => (
          <StudentLearningCohortRow
            key={c.enrollmentId}
            cohort={c}
            busy={switchBusy||loading}
            onRequestSwitch={c.canSwitchToAiSelfStudy ? () => { setSwitchError(''); setSwitchTarget(c) } : undefined}
            onResumeActivation={c.canResumeAiActivation ? () => { void executeSwitchOrResume(c) } : undefined}
          />
        ))}
        {waitingHistory.length > 0 && (
          <section className="min-w-0 space-y-2">
            <h3 className="text-sm font-black text-[#0f2b46]">سجل طلبات الانتظار السابقة</h3>
            {waitingHistory.map(entry => (
              <div key={entry.admissionId} className="min-w-0 space-y-1 rounded-xl bg-slate-50 p-3">
                <p className="break-words text-sm font-bold">{entry.programTitle}</p>
                <p className="break-all text-xs text-slate-600">مرجع الطلب: {entry.reference}</p>
                <StudentLearningWaitingRequests admissionId={entry.admissionId} readOnly />
              </div>
            ))}
          </section>
        )}
        {(rows.length > 0 || legacyChoices.length > 0) && (
          <p className="text-xs leading-6 text-slate-600">التسجيلات النشطة القائمة تستمر دون تغيير. عند إطلاق الدفعة الجديدة، حدّث بوابة الطالب للوصول إلى التسجيل الدراسي.</p>
        )}
      </CardContent>

      <Dialog open={Boolean(legacyTarget)} onOpenChange={open => { if (!open && !switchBusy) setLegacyTarget(null) }}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-right font-black">تأكيد اختيار آلية الدراسة</DialogTitle>
            <DialogDescription className="break-words text-right leading-6">
              سيتم حفظ اختيارك لبرنامج «{legacyTarget?.app.programTitle}»: {legacyTarget?.mode === 'HUMAN_LECTURER' ? 'الدراسة بمحاضر بشري وانتظار إطلاق الدفعة بعد استيفاء الشروط المالية' : 'متابعة الدراسة بالذكاء الاصطناعي وفق آلية السداد الحالية'}. لا رسوم إضافية ولا تغيير للتقسيط أو المدفوعات.
            </DialogDescription>
          </DialogHeader>
          {switchError && <p role="alert" className="text-xs text-red-700">{switchError}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={switchBusy} onClick={() => setLegacyTarget(null)}>تراجع</Button>
            <Button type="button" disabled={switchBusy||loading||!legacyTargetAvailable} onClick={confirmLegacyChoice}>{switchBusy ? 'جارٍ الحفظ…' : 'تأكيد الاختيار المجاني'}</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={Boolean(switchTarget)} onOpenChange={(open) => { if (!open && !switchBusy) setSwitchTarget(null) }}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle className="text-right font-black text-[#0f2b46]">تأكيد التحويل المجاني إلى الدراسة بالذكاء الاصطناعي</DialogTitle>
            <DialogDescription className="text-right text-xs leading-6 text-slate-600">
              سيتم تحويل طلبك في برنامج «{switchTarget?.programTitle}» مجاناً بالكامل (بدون أي رسوم نقل أو تأجيل) من مسار المحاضر البشري إلى مسار الدراسة بالذكاء الاصطناعي، مع تحرير مقعد الانتظار والاحتفاظ بكامل مدفوعاتك ومنحك. لا يمكن التحويل العكسي بعد التنفيذ.
            </DialogDescription>
          </DialogHeader>
          {switchError && <p role="alert" className="rounded-lg bg-red-50 p-2.5 text-xs font-bold text-red-700">{switchError}</p>}
          {switchTarget&&!loading&&!currentTarget(switchTarget)&&<p role="status" className="text-xs text-amber-800">تغيرت حالة الطلب؛ أغلق التأكيد وراجع السجل الحالي.</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={switchBusy} onClick={() => setSwitchTarget(null)}>تراجع</Button>
            <Button type="button" disabled={switchBusy||loading||!switchTarget||!currentTarget(switchTarget)} onClick={confirmSwitchToAi} className="bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
              {switchBusy ? 'جارٍ التحويل…' : 'تأكيد التحويل المجاني'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

export function StudentLearningCohortRow({
  cohort: c,
  busy,
  onRequestSwitch,
  onResumeActivation,
}: {
  cohort: StudentCohort
  busy?: boolean
  onRequestSwitch?: () => void
  onResumeActivation?: () => void
}) {
  const admissionId = c.admissionId || (c.waiting && c.enrollmentId.startsWith('waiting:') ? c.enrollmentId.slice('waiting:'.length) : null)
  const modeLabel = approvedTeachingModeLabel(c.teachingMode)
  const blocked=c.status!=='STARTED'&&c.refundBlocked===true
  return (
    <div className="space-y-2 rounded-xl bg-slate-50 p-3">
      <h3 className="break-words text-sm font-black">{c.programTitle} — {c.title}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{labels[c.status] || c.status}</Badge>
        {modeLabel && <Badge variant="secondary">نمط الدراسة المعتمد: {modeLabel}</Badge>}
      </div>
      {blocked&&<p className="rounded-lg bg-amber-50 p-2 text-xs font-bold text-amber-900">يوجد طلب استرداد سارٍ لهذا البرنامج. التحويل أو استكمال التفعيل غير متاح حاليًا؛ راجع مكتب المالية لمتابعة الطلب.</p>}
      {c.waiting && c.status!=='WAITING_CLARIFICATION' && !blocked && typeof c.financiallyEligible === 'boolean' && (
        <p className="text-sm">{c.financiallyEligible ? 'المتطلبات المالية مستوفاة' : 'المتطلبات المالية غير مستوفاة حاليًا'}</p>
      )}
      {c.waiting && <p className="text-xs leading-6 text-slate-700">لم يبدأ تسجيل الدراسة بعد؛ لا تُحتسب مدة الانتظار من مدة البرنامج.</p>}
      {c.status === 'SWITCHED_ACTIVATION_PENDING' && (
        <p className="text-xs leading-6 text-amber-800">تم حفظ التحويل للدراسة بالذكاء الاصطناعي وتحرير مقعد الانتظار دون أي رسوم.{!blocked&&' يمكنك استكمال التفعيل مباشرة دون إعادة حجز.'}</p>
      )}
      {c.scheduledStartAt && <p className="text-sm">الموعد المعتمد: {new Date(c.scheduledStartAt).toLocaleString('ar-EG')}</p>}
      {c.status === 'STARTED' && c.activatedAt && (
        <p className="text-sm">بداية الدراسة الفعلية: <time dateTime={c.activatedAt}>{new Date(c.activatedAt).toLocaleString('ar-EG')}</time></p>
      )}
      {!blocked&&c.status!=='STARTED'&&c.canSwitchToAiSelfStudy && onRequestSwitch && (
        <div className="pt-1">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRequestSwitch} className="border-[#0f2b46]/30 text-xs font-extrabold text-[#0f2b46]">
            التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي
          </Button>
        </div>
      )}
      {!blocked&&c.status!=='STARTED'&&c.canResumeAiActivation && onResumeActivation && (
        <div className="pt-1">
          <Button type="button" size="sm" disabled={busy} onClick={onResumeActivation} className="bg-[#0f2b46] text-xs font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">
            {busy ? 'جارٍ التفعيل…' : 'استكمال تفعيل الدراسة بالذكاء الاصطناعي'}
          </Button>
        </div>
      )}
      {admissionId && c.status !== 'WAITING_PREPARATION' && c.status !== 'SWITCHED_ACTIVATION_PENDING' && <StudentLearningWaitingRequests admissionId={admissionId} />}
    </div>
  )
}
