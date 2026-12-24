'use client'

import { useState } from 'react'
import { api } from '@/lib/store'
import { validateProviderCostPolicyUpdate, type ProviderCostPolicy, type ProviderCostPolicyUpdate, type ProviderPaidMode } from '@/lib/ai-provider-cost-policy'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

type Snapshot = ProviderCostPolicyUpdate & { revision: string; mode: 'legacy' | 'explicit'; providers: string[] }
type DraftRow = { allowPaid: boolean; allowUnknown: boolean; daily: string; monthly: string }
type Draft = { rows: Record<string, DraftRow>; paidMode: ProviderPaidMode; daily: string; monthly: string }
const capText = (cap: number | null) => cap === null ? '' : String(cap)
const capValue = (text: string) => text.trim() === '' ? null : Number(text)
const defaultRow = (): DraftRow => ({ allowPaid: false, allowUnknown: false, daily: '0', monthly: '0' })
function makeDraft(snapshot: Snapshot): Draft {
  return {
    rows: Object.fromEntries(snapshot.providers.map(id => {
      const policy = snapshot.policies[id]
      return [id, policy ? { allowPaid: policy.allowPaid, allowUnknown: policy.allowUnknown, daily: capText(policy.dailyLimitUsd), monthly: capText(policy.monthlyLimitUsd) } : defaultRow()]
    })),
    paidMode: snapshot.paidMode,
    daily: capText(snapshot.globalDailyLimitUsd), monthly: capText(snapshot.globalMonthlyLimitUsd),
  }
}

export function AdminAiCostPolicy({ onSaved }: { onSaved?: () => void }) {
  const { toast } = useToast()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')

  async function load() {
    setBusy(true); setError('')
    try {
      const data = await api<Snapshot>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'text-ai-cost-policy-read' }) })
      setSnapshot(data); setDraft(makeDraft(data))
    } catch (e: any) { setError(e?.message || 'تعذر قراءة سياسة التكلفة') }
    finally { setBusy(false) }
  }
  function updateProvider(id: string, patch: Partial<DraftRow>) {
    setDraft(current => current ? { ...current, rows: { ...current.rows, [id]: { ...current.rows[id], ...patch } } } : current)
  }
  const policy = snapshot && draft ? validateProviderCostPolicyUpdate({
    paidMode: draft.paidMode, globalDailyLimitUsd: capValue(draft.daily), globalMonthlyLimitUsd: capValue(draft.monthly),
    policies: Object.fromEntries(Object.entries(draft.rows).map(([id, row]): [string, ProviderCostPolicy] => [id, {
      allowPaid: row.allowPaid, allowUnknown: row.allowUnknown, dailyLimitUsd: capValue(row.daily), monthlyLimitUsd: capValue(row.monthly),
    }])),
  }, new Set(snapshot.providers)) : null
  const paidProviders = policy ? Object.entries(policy.policies).filter(([, p]) => p.allowPaid).map(([id]) => id) : []
  const unknownProviders = policy ? Object.entries(policy.policies).filter(([, p]) => p.allowPaid && p.allowUnknown).map(([id]) => id) : []
  async function save() {
    if (!snapshot || !policy || busy) return
    setBusy(true); setError(''); setConfirm(false)
    try {
      const data = await api<Snapshot>('/api/admin/system', { method: 'POST', body: JSON.stringify({ action: 'text-ai-cost-policy-save', revision: snapshot.revision, confirmed: true, policy }) })
      setSnapshot(data); setDraft(makeDraft(data))
      toast({ title: 'تم حفظ سياسة التكلفة الصريحة' })
      onSaved?.()
    } catch (e: any) { setError(e?.message || 'تعذر الحفظ؛ أعد التحميل إذا تغيرت السياسة') }
    finally { setBusy(false) }
  }

  return <Card><CardContent className="space-y-3 py-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><p className="text-sm font-black text-slate-900">أذونات التكلفة لكل مزود</p>
        <p className="text-xs text-slate-600">الحفظ صريح؛ لا اتصال بالمزود ولا تفعيل تلقائي. السقوف تقديرات محلية وليست كشفًا لفاتورة المزود.</p></div>
      <Button type="button" variant="outline" size="sm" onClick={load} disabled={busy}>{snapshot ? 'إعادة تحميل السياسة' : 'عرض وتعديل السياسة'}</Button>
    </div>
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
    {snapshot && draft && <>
      {snapshot.mode === 'legacy' ? <p className="rounded bg-amber-50 p-2 text-xs text-amber-900">الإعداد الحالي قديم ولم تُفعّل أذونات مستقلة. تفعيل السياسة الصريحة قد يستبعد نماذج مجهولة التكلفة لم يؤذن بها. راجع المزودين قبل الحفظ.</p> : <p className="text-xs font-bold text-emerald-700">سياسة مستقلة مفعّلة. لا يُسمح بالمدفوع لمزود آخر لمجرد تفعيل الوضع العام.</p>}
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-xs font-bold">سياسة المدفوع العامة<select aria-label="سياسة المدفوع العامة" className="mt-1 w-full rounded border p-2 text-sm" value={draft.paidMode} onChange={e => setDraft({ ...draft, paidMode: e.target.value as ProviderPaidMode })}>
          <option value="off">متوقف بالكامل</option><option value="last_resort">آخر البدائل المصرح بها</option><option value="critical_first">أولوية للمهام الحرجة فقط</option>
        </select></label>
        <label className="text-xs font-bold">السقف العام اليومي $<Input type="number" min="0" step="any" placeholder="فارغ = بلا سقف" value={draft.daily} onChange={e => setDraft({ ...draft, daily: e.target.value })} /></label>
        <label className="text-xs font-bold">السقف العام الشهري $<Input type="number" min="0" step="any" placeholder="فارغ = بلا سقف" value={draft.monthly} onChange={e => setDraft({ ...draft, monthly: e.target.value })} /></label>
      </div>
      <p className="text-[11px] text-slate-600">للمزود: صفر يمنع الإنفاق، وفارغ يعني بلا سقف تقديري. المجهول يحتاج إذنًا منفصلًا وسقفًا موجبًا. لإيقاف المدفوع كله اختر «متوقف بالكامل».</p>
      <div className="max-h-[28rem] space-y-2 overflow-y-auto">
        {snapshot.providers.map(id => { const row = draft.rows[id]; return <div key={id} className="grid gap-2 rounded border p-2 sm:grid-cols-5 sm:items-center">
          <bdi dir="ltr" className="break-all text-xs font-bold">{id}</bdi>
          <label className="flex items-center gap-2 text-xs"><Switch aria-label={`السماح بالمدفوع ${id}`} checked={row.allowPaid} onCheckedChange={allowPaid => updateProvider(id, { allowPaid, ...(!allowPaid ? { allowUnknown: false } : {}) })} />مدفوع</label>
          <label className="flex items-center gap-2 text-xs"><Switch aria-label={`السماح بالمجهول ${id}`} checked={row.allowUnknown} disabled={!row.allowPaid} onCheckedChange={allowUnknown => updateProvider(id, { allowUnknown })} />مجهول التكلفة</label>
          <label className="text-xs">يومي $<Input aria-label={`سقف يومي ${id}`} type="number" min="0" step="any" disabled={!row.allowPaid} value={row.daily} onChange={e => updateProvider(id, { daily: e.target.value })} /></label>
          <label className="text-xs">شهري $<Input aria-label={`سقف شهري ${id}`} type="number" min="0" step="any" disabled={!row.allowPaid} value={row.monthly} onChange={e => updateProvider(id, { monthly: e.target.value })} /></label>
        </div> })}
      </div>
      {!policy && <p role="alert" className="text-xs text-rose-700">تحقق من السقوف والإذن بالمجهول؛ السقف العام المسموح إما موجب أو فارغ.</p>}
      <Button type="button" disabled={busy || !policy} onClick={() => setConfirm(true)}>مراجعة السياسة قبل الحفظ</Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}><AlertDialogContent dir="rtl"><AlertDialogHeader>
        <AlertDialogTitle>تأكيد سياسة تكلفة الذكاء</AlertDialogTitle>
        <AlertDialogDescription>الوضع العام: {draft.paidMode === 'off' ? 'متوقف' : draft.paidMode === 'last_resort' ? 'آخر البدائل' : 'أولوية الحرجة'}. المزوّدون المصرح لهم بالمدفوع: {paidProviders.join('، ') || 'لا أحد'}. المصرح بالتكلفة المجهولة: {unknownProviders.join('، ') || 'لا أحد'}. هذه السياسة قد تسمح باستدعاءات مدفوعة لاحقًا ضمن الأذونات والسقوف المقدّرة، ولا تضمن مبلغ الفاتورة الحقيقي. راجع أي سقف فارغ لأنه غير محدود تقديريًا.</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>إلغاء</AlertDialogCancel><AlertDialogAction disabled={busy || !policy} onClick={save}>أؤكد حفظ الأذونات</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </>}
  </CardContent></Card>
}
