'use client'
import { useEffect, useState } from 'react'
import type { CampusMetricSnapshot, readReplyDiagnostics } from '@/lib/campus-metrics-view'

type DetailedSnapshot = CampusMetricSnapshot & {
  diagnostics?: ReturnType<typeof readReplyDiagnostics>
  tickets?: Array<{id:string;created:number;closed:number}> | null
}

export default function CampusMetrics() {
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<{ generation:number; snapshot?:DetailedSnapshot; error?:string }>()
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/campus/metrics?diagnostics=1', { cache:'no-store', signal:controller.signal }).then(async response => {
      if (!response.ok) throw new Error()
      const snapshot:DetailedSnapshot = await response.json()
      if (!controller.signal.aborted) setState({ generation:reload, snapshot })
    }).catch(() => {
      if (!controller.signal.aborted) setState({ generation:reload,error:'تعذّر قراءة القياسات. جرّب التحديث.' })
    })
    return () => controller.abort()
  }, [reload])
  const current = state?.generation === reload ? state : undefined
  const snapshot = current?.snapshot
  const tickets = new Map(snapshot?.tickets?.map(row=>[row.id,row] as const))
  const diagnostics = new Map(snapshot?.diagnostics?.map(row=>[row.id,row] as const))
  const count = (n:number)=>n.toLocaleString('ar')
  return <section aria-label="تشخيص المحادثات المجمّع" className="min-w-0 space-y-3 rounded-xl border bg-white p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>قياسات المحادثات المجمّعة{snapshot && <> · <bdi>{snapshot.month}</bdi></>}</strong>
      <button type="button" disabled={!current} className="min-h-11 rounded-lg border px-3" onClick={()=>setReload(x=>x+1)}>تحديث القياسات</button>
    </div>
    {!current&&<p role="status">جارٍ قراءة القياسات…</p>}
    {current?.error&&<p role="alert">{current.error}</p>}
    {snapshot&&<>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.ai+snapshot.totals.records)}</b>أسئلة لها رد مسجّل</div>
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.visit)}</b>إشارات دخول</div>
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.ai)}</b>ردود بصياغة الذكاء</div>
        <div className="rounded bg-teal-50 p-3"><b className="block">{count(snapshot.totals.records)}</b>ردود من غير صياغة الذكاء</div>
      </div>
      <p className="text-sm text-slate-700">«من غير صياغة الذكاء» يشمل ردود السجل القديمة وحالات التعذّر. لا يُحسب منه عدد الأعطال. يبدأ قياس الزمن من وصول السؤال حتى تجهيز الرد على الخادم. قد يتعذّر استرجاع جزء من السجل مع نجاح صياغة بقية الجواب. طلبات المراجعة تخص ما سُجّل هذا الشهر بتوقيت UTC، والمغلق منها بحسب حالته الحالية.</p>
      {snapshot.tickets===null && <p role="status">تعذّرت قراءة سجل طلبات المراجعة. أعد تحديث القياسات.</p>}
      <ul className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {snapshot.offices.map(office=>{
          const ticket = tickets.get(office.id)
          const item = diagnostics.get(office.id)
          return <li key={office.id} className="min-w-0 rounded border p-2 [overflow-wrap:anywhere]">
          <strong className="block">{office.label}</strong>
          <span>ذكاء {count(office.ai)} · دون صياغة ذكاء {count(office.records)}</span>
          {ticket && <p className="mt-2 text-sm">
            طلبات المراجعة المسجّلة {count(ticket.created)} · المغلق منها {count(ticket.closed)}
          </p>}
          {item && item.samples>0 &&
            <div className="mt-2 space-y-1 text-sm text-slate-700">
              <p>الردود المقاسة {count(item.samples)} · متوسط الزمن {count(item.averageMs ?? 0)} مللي ثانية</p>
              <p>تعذّر الصياغة {count(item.phrasing)} · فشل الاسترجاع {count(item.retrieval)}</p>
              <p>رفض معلومات غير موثقة {count(item.invention)} · غياب سجل {count(item.missing)}</p>
              <p>الذكاء متوقف {count(item.disabled)}</p>
            </div>}
        </li>})}
      </ul>
    </>}
  </section>
}
