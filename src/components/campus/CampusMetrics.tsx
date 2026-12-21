'use client'
import { useEffect, useState } from 'react'
import type { CampusMetricSnapshot } from '@/lib/campus-metrics-view'

export default function CampusMetrics() {
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<{ generation:number; snapshot?:CampusMetricSnapshot; error?:string }>()
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/campus/metrics', { cache:'no-store', signal:controller.signal }).then(async response => {
      if (!response.ok) throw new Error()
      const snapshot:CampusMetricSnapshot = await response.json()
      if (!controller.signal.aborted) setState({ generation:reload, snapshot })
    }).catch(() => {
      if (!controller.signal.aborted) setState({ generation:reload,error:'تعذّر قراءة القياسات. جرّب التحديث.' })
    })
    return () => controller.abort()
  }, [reload])
  const current = state?.generation === reload ? state : undefined
  const snapshot = current?.snapshot
  const count = (n:number)=>n.toLocaleString('ar')
  return <section aria-label="تشخيص المحادثات المجمّع" className="min-w-0 space-y-3 rounded-xl border bg-white p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>قياسات المحادثات المجمّعة{snapshot && <> · <bdi>{snapshot.month}</bdi></>}</strong>
      <button type="button" disabled={!current} className="min-h-11 rounded-lg border px-3" onClick={()=>setReload(x=>x+1)}>تحديث القياسات</button>
    </div>
    {!current&&<p role="status">جارٍ قراءة القياسات…</p>}
    {current?.error&&<p role="alert">{current.error}</p>}
    {snapshot&&<>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.visit)}</b>إشارات دخول</div>
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.ai)}</b>ردود بصياغة الذكاء</div>
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.records)}</b>ردود من غير صياغة الذكاء</div>
      </div>
      <p className="text-sm text-slate-700">«من غير صياغة الذكاء» يشمل ردود السجل القديمة وحالات التعذّر. لا يُحسب منه عدد الأعطال. زمن الرد وأسباب التعذّر ونتيجة تنفيذ الخدمة غير مقاسة هنا.</p>
      <ul className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {snapshot.offices.map(office=><li key={office.id} className="min-w-0 rounded border p-2 [overflow-wrap:anywhere]">
          <strong className="block">{office.label}</strong>
          <span>ذكاء {count(office.ai)} · دون صياغة ذكاء {count(office.records)}</span>
        </li>)}
      </ul>
    </>}
  </section>
}
