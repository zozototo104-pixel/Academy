'use client'
import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Data = {
  policy: string | null; state: string; committeeRevision: number; lifecycleRevision: number
  criteria: { key: string; label: string; weight: number }[]; expectedCount: number; submittedCount: number
  canSubmit: boolean; canApprove: boolean; own: { criteria: Record<string,number>; score: number; note: string } | null
  rows: { id: string; name: string; criteria: Record<string,number>; score: number; note: string }[]
  proposedScore: number | null; approvedScore: number | null
}
export function DefenseMemberEvaluationPanel({ sessionId, onChanged }: { sessionId: string; onChanged?: () => void }) {
  const [open,setOpen] = useState(false)
  const [data,setData] = useState<Data | null>(null)
  const [reload,setReload] = useState(0)
  const [values,setValues] = useState<Record<string,string>>({})
  const [note,setNote] = useState('')
  const [confirm,setConfirm] = useState(false)
  const [requestId,setRequestId] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  useEffect(() => {
    if (!open) return
    let cancelled = false
    api<Data>('/api/defense/evaluations?' + new URLSearchParams({ sessionId }))
      .then(value => { if (!cancelled) { setData(value); setError('') } })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : 'تعذر تحميل التقييم') })
    return () => { cancelled = true }
  },[open,sessionId,reload])
  const valid = !!data && data.criteria.every(item => values[item.key]?.trim() && Number.isFinite(Number(values[item.key])) && Number(values[item.key]) >= 0 && Number(values[item.key]) <= 10)
  function edit() { setConfirm(false); setRequestId(''); setError('') }
  async function save(action: 'SUBMIT' | 'APPROVE') {
    if (!data || !confirm || busy || note.trim().length < 10 || (action === 'SUBMIT' ? !data.canSubmit || !valid : !data.canApprove)) return
    const key = requestId || crypto.randomUUID()
    setRequestId(key); setBusy(true); setError('')
    try {
      await api('/api/defense/evaluations', { method:'POST',body:JSON.stringify({ sessionId,requestId:key,action,
        committeeRevision:data.committeeRevision,lifecycleRevision:data.lifecycleRevision,note,confirmed:true,
        ...(action === 'SUBMIT' ? { criteria:Object.fromEntries(data.criteria.map(item => [item.key,Number(values[item.key])])) } : { expectedScore:data.proposedScore }),
      }) })
      setConfirm(false); setNote(''); setRequestId(''); setData(null); setReload(v=>v+1)
      if (action === 'APPROVE') onChanged?.()
    } catch(err) { setError(err instanceof Error ? err.message : 'تعذر حفظ التقييم') } finally { setBusy(false) }
  }
  return <section className="space-y-2 rounded border p-2 text-xs" dir="rtl">
    <Button type="button" size="sm" variant="outline" aria-expanded={open} disabled={busy} onClick={()=>{setOpen(!open);setData(null)}}>التقييم الفردي للجنة واعتماد التجميع</Button>
    {open && <>
      {!data && !error && <p>جارٍ تحميل التقييم...</p>}
      {data && (!data.policy ? <p>محاولة سابقة: لا تُستنتج تقييمات فردية بأثر رجعي.</p> : <>
        <p>التقييم بعد إتمام المناقشة البشرية. المعايير المعتمدة في النظام من 10، ويُحسب متوسط درجات الأعضاء الموثق حضورهم عند البدء والإنهاء. لا تدخل درجة الذكاء الاصطناعي في الحساب.</p>
        <p>التقييمات المسجلة: {data.submittedCount}/{data.expectedCount}</p>
        {data.own && <p>تقييمك المحفوظ: {data.own.score}/100 — {data.own.note}</p>}
        {data.rows.map(row=><div key={row.id} className="rounded bg-slate-50 p-2"><p>{row.name}: {row.score}/100</p><p className="whitespace-pre-wrap">{row.note}</p>{data.criteria.map(item=><p key={item.key}>{item.label}: {row.criteria[item.key]}/10</p>)}</div>)}
        {data.approvedScore != null ? <p className="font-bold">الدرجة المجمعة المعتمدة: {data.approvedScore}/100. تسجيل النتيجة النهائية إجراء مستقل.</p> : <>
          {data.canSubmit && data.criteria.map(item=><label key={item.key} className="block">{item.label} ({item.weight}%)<Input aria-label={item.label} type="number" min={0} max={10} step="0.1" value={values[item.key] || ''} disabled={busy} onChange={e=>{edit();setValues(old=>({...old,[item.key]:e.target.value}))}} /></label>)}
          {data.canApprove && <p>الدرجة المجمعة المقترحة: {data.proposedScore}/100</p>}
          {(data.canSubmit || data.canApprove) && <>
            <Textarea aria-label="مبررات التقييم" value={note} maxLength={2000} disabled={busy} onChange={e=>{edit();setNote(e.target.value)}} />
            <label className="flex gap-2"><input type="checkbox" checked={confirm} disabled={busy} onChange={e=>setConfirm(e.target.checked)} />أؤكد صحة التقييم وحفظه كسجل نهائي غير قابل للاستبدال تلقائياً</label>
            {data.canSubmit && <Button type="button" size="sm" disabled={busy || !confirm || !valid || note.trim().length<10} onClick={()=>void save('SUBMIT')}>حفظ تقييمي الفردي</Button>}
            {data.canApprove && <Button type="button" size="sm" disabled={busy || !confirm || note.trim().length<10} onClick={()=>void save('APPROVE')}>اعتماد متوسط اللجنة</Button>}
          </>}
        </>}
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>{setData(null);setReload(v=>v+1)}}>تحديث التقييمات</Button>
      </>)}
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </>}
  </section>
}
