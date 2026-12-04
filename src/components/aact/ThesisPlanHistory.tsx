'use client'

import { useState, useEffect } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'

type Decision = { id: string; action: string; note: string; authorName: string | null; createdAt: string }
type Plan = { id: string; version: number; title: string; abstract: string; fileNote: string | null; origin: string; createdAt: string; decisions: Decision[] }
type History = { currentVersion: number; total: number; page: number; pageSize: number; revisions: Plan[] }
const labels: Record<string, string> = {
  APPROVE_PLAN: 'اعتماد الخطة', REQUEST_PLAN_REVISION: 'طلب تعديل الخطة', APPROVE_TITLE_CHANGE: 'تغيير العنوان وإعادة فتح الخطة',
}

export function ThesisPlanHistory({ thesisId, updatedAt }: { thesisId: string; updatedAt?: string | null }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [data, setData] = useState<History | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const key = thesisId + ':' + (updatedAt || '') + ':' + page + ':' + reload
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<History>('/api/thesis/plan-history?' + new URLSearchParams({ thesisId, page: String(page) }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر تحميل السجل') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [open, thesisId, page, key])

  return <div className="min-w-0 max-w-full space-y-2 rounded-lg border border-slate-200 p-3 text-xs [overflow-wrap:anywhere]" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) setReload(value => value + 1) }}>
      {open ? 'إغلاق سجل الخطط' : 'عرض سجل نسخ الخطة وقراراتها'}
    </Button>
    {open && (loadedKey !== key ? <p role="status">جارٍ التحميل...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : data && <>
      <p className="font-bold">عدد النسخ المحفوظة: {data.total}</p>
      {!data.revisions.length && <p>لا يوجد سجل نسخ مستقل لهذا البحث التاريخي. تبقى بياناته الحالية وقراراته السابقة محفوظة.</p>}
      {data.revisions.map(revision => <div key={revision.id} className="min-w-0 max-w-full space-y-2 rounded border bg-slate-50 p-3">
        <p className="font-bold">{revision.origin === 'LEGACY_SNAPSHOT' ? 'لقطة تاريخية — ليست إثبات اعتماد سابق' : 'مراجعة الخطة ' + revision.version} · {new Date(revision.createdAt).toLocaleString('ar-EG')}</p>
        <p>{revision.title}</p>
        <details><summary className="font-bold">عرض نص الخطة المحفوظ</summary><p className="whitespace-pre-wrap break-words">{revision.abstract}</p>{revision.fileNote && <p>ملاحظة التسليم: {revision.fileNote}</p>}</details>
        {revision.decisions.map(decision => <div key={decision.id} className="rounded bg-white p-2">
          <p className="font-bold">{labels[decision.action] || decision.action} — {decision.authorName || 'غير محدد'}</p>
          <p className="whitespace-pre-wrap break-words">{decision.note}</p>
          <p>{new Date(decision.createdAt).toLocaleString('ar-EG')}</p>
        </div>)}
      </div>)}
      {data.total > data.pageSize && <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>السابق</Button>
        <span>{data.page} / {Math.ceil(data.total / data.pageSize)}</span>
        <Button type="button" size="sm" variant="outline" disabled={data.page * data.pageSize >= data.total} onClick={() => setPage(data.page + 1)}>التالي</Button>
      </div>}
    </>)}
  </div>
}
