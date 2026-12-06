'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { StudentLearningWaitingRequests } from '@/components/aact/StudentLearningWaitingRequests'
import { approvedTeachingModeLabel, type TeachingMode } from '@/lib/learning-plan-policy'

type StudentCohort = { enrollmentId: string; programId: string; programTitle: string; title: string; status: 'COLLECTING' | 'RECOMMENDED' | 'SCHEDULE_APPROVED' | 'UNDER_REVIEW' | 'WAITING' | 'STARTED'; teachingMode?: TeachingMode | null; scheduledStartAt: string | null; activatedAt?: string | null; waiting?:boolean; financiallyEligible?:boolean }
const labels = { COLLECTING: 'بانتظار تنظيم الدفعة', RECOMMENDED: 'موعد بانتظار الاعتماد', SCHEDULE_APPROVED: 'موعد الدفعة معتمد', UNDER_REVIEW: 'قيد مراجعة الخطة', WAITING:'بانتظار الدفعة', STARTED:'بدأت الدراسة' }
export function StudentLearningCohorts() {
  const [rows,setRows] = useState<StudentCohort[]>([])
  const [failed,setFailed] = useState(false)
  const [loading,setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try { setRows((await api<{cohorts:StudentCohort[]}>('/api/my/learning-cohorts')).cohorts); setFailed(false) }
    catch { setRows([]); setFailed(true) }
    finally { setLoading(false) }
  }, [])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  if (loading && rows.length === 0) return null
  if (!failed && rows.length === 0) return null
  return <Card className="mb-5 min-w-0 border-[#0f2b46]/10" dir="rtl"><CardContent className="space-y-3 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-black text-[#0f2b46]">دفعاتي الدراسية</h2><Button variant="outline" type="button" disabled={loading} onClick={load}>تحديث</Button></div>
    {failed && <p role="alert" className="text-xs text-red-700">تعذر تحميل بيانات الدفعات، أعد المحاولة.</p>}
    {rows.map(c => <StudentLearningCohortRow key={c.enrollmentId} cohort={c} />)}
    <p className="text-xs leading-6 text-slate-600">التسجيلات النشطة القائمة تستمر دون تغيير. عند إطلاق الدفعة الجديدة، حدّث بوابة الطالب للوصول إلى التسجيل الدراسي.</p>
  </CardContent></Card>
}

export function StudentLearningCohortRow({ cohort: c }: { cohort: StudentCohort }) {
  const admissionId = c.waiting && c.enrollmentId.startsWith('waiting:') ? c.enrollmentId.slice('waiting:'.length) : null
  const modeLabel = approvedTeachingModeLabel(c.teachingMode)
  return <div className="space-y-2 rounded-xl bg-slate-50 p-3">
      <h3 className="break-words text-sm font-black">{c.programTitle} — {c.title}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{labels[c.status]}</Badge>
        {modeLabel && <Badge variant="secondary">نمط الدراسة المعتمد: {modeLabel}</Badge>}
      </div>
      {c.waiting && typeof c.financiallyEligible === 'boolean' && <p className="text-sm">{c.financiallyEligible ? 'المتطلبات المالية مستوفاة' : 'المتطلبات المالية غير مستوفاة حاليًا'}</p>}
      {c.waiting&&<p className="text-xs leading-6 text-slate-700">لم يبدأ تسجيل الدراسة بعد؛ لا تُحتسب مدة الانتظار من مدة البرنامج.</p>}
      {c.scheduledStartAt && <p className="text-sm">الموعد المعتمد: {new Date(c.scheduledStartAt).toLocaleString('ar-EG')}</p>}
      {c.status === 'STARTED' && c.activatedAt && <p className="text-sm">بداية الدراسة الفعلية: <time dateTime={c.activatedAt}>{new Date(c.activatedAt).toLocaleString('ar-EG')}</time></p>}
      {admissionId && <StudentLearningWaitingRequests admissionId={admissionId} />}
  </div>
}
