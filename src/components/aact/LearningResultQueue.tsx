'use client'
import { useState } from 'react'
import { api } from '@/lib/store'
import type { ResultQueue } from '@/lib/learning-result-queue'

type Item = ResultQueue['items'][number]
const button = 'rounded border px-3 py-2 text-sm disabled:opacity-50'

function ResultItem({ item, admin, programId, cohortId }: { item: Item; admin: boolean; programId: string; cohortId: string }) {
  const [state, setState] = useState<'idle'|'loading'|'changed'|'error'|'ready'>('idle')
  const [entry, setEntry] = useState<NonNullable<Item['result']> | null>(null)
  async function review() {
    if (!admin) return
    setState('loading')
    try {
      const query = new URLSearchParams({ programId, recommendationId: item.id })
      if (cohortId) query.set('cohortId', cohortId)
      const view = await api<ResultQueue>('/api/learning-result-queue?' + query)
      const result = view.items.find(row=>row.id===item.id)?.result
      if (!result) {
        setState('changed'); return
      }
      setEntry(result); setState('ready')
    } catch { setState('error') }
  }
  return <li className="min-w-0 space-y-2 break-words rounded border p-2 text-sm">
    <strong>{item.name} · {item.cohort} · الفصل {item.semester.toLocaleString('ar')}</strong>
    <p>تاريخ التوصية: <time dateTime={item.at}>{new Date(item.at).toLocaleString('ar')}</time></p>
    {admin && <button type="button" className={button} onClick={review} disabled={state==='loading'}>مراجعة النتيجة الرسمية</button>}
    {state==='changed' && <p role="status">لم تعد التوصية مطابقة أو تغيّرت شروط اعتمادها. حدّث القائمة.</p>}
    {state==='error' && <p role="alert">تعذّرت مراجعة النتيجة. أعد المحاولة.</p>}
    {state==='ready' && entry && <div aria-label="تفاصيل النتيجة الرسمية"><p>المعدل الرسمي للفصل: {entry.average?.toLocaleString('ar')}</p>
      <ul>{entry.components.map(c=><li key={c.key}>{c.label}: {c.exempt?'معفى':c.score?.toLocaleString('ar')??'غير مرصود'}</li>)}</ul>
      <a className="underline" href="/?view=admin&tab=certs">فتح شاشة المصادقة الإدارية الحالية</a>
      <p className="text-xs">عرض التوصية لا يعتمد النتيجة ولا يصدر شهادة.</p>
    </div>}
  </li>
}

export function LearningResultQueue({ programId, cohortId }: { programId: string; cohortId: string }) {
  const [page, setPage] = useState<ResultQueue|null>(null)
  const [state, setState] = useState<'idle'|'loading'|'error'|'ready'>('idle')
  async function load(cursor: ResultQueue['next'] = null) {
    setState('loading'); setPage(null)
    try {
      const query = new URLSearchParams({ programId })
      if (cohortId) query.set('cohortId', cohortId)
      if (cursor) { query.set('beforeTime', cursor.at); query.set('beforeId', cursor.id) }
      setPage(await api<ResultQueue>('/api/learning-result-queue?' + query)); setState('ready')
    } catch { setState('error') }
  }
  return <section className="min-w-0 space-y-2" aria-label="توصيات نتائج الفصول">
    <h5 className="font-bold">توصيات نتائج الفصول بانتظار قرار الإدارة</h5>
    <button type="button" className={button} disabled={state==='loading'} onClick={()=>load()}>{state==='idle'?'عرض التوصيات':'تحديث التوصيات'}</button>
    {state==='loading' && <p role="status">جارٍ التحقق من التوصيات وشروطها الحالية…</p>}
    {state==='error' && <p role="alert">تعذّر التحقق من التوصيات. أعد المحاولة.</p>}
    {page && <><p className="text-xs">القائمة حسب البرنامج والدفعة المختارين، من الأحدث. أسباب التغيير والتواريخ أدناه تخص السجل الرقابي فقط.</p>
      {!page.items.length && <p>لا توجد توصيات صالحة تنتظر القرار في هذه الصفحة.</p>}
      <ul className="space-y-2">{page.items.map(item=><ResultItem key={item.id} item={item} admin={page.admin} programId={programId} cohortId={cohortId}/>)}</ul>
      {page.next && <button className={button} type="button" onClick={()=>load(page.next)}>فحص توصيات أقدم</button>}
    </>}
  </section>
}
