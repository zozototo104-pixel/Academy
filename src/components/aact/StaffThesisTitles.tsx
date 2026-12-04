'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useToast } from '@/hooks/use-toast'
import { isMandatoryThesisTitle } from '@/lib/thesis-title-authority'

type Offer = { id: string; title: string; rationale: string; status: string; proposedById: string; proposedByName: string; changeFromThesisId?: string | null; changeFromFileVersion?: number | null; changeFromTitle?: string | null }
type TitleRequest = { id: string; proposedTitle: string; rationale?: string; status: string; adminNote?: string; mandatoryPolicyRef?: string | null; mandatoryRevokedAt?: string | null; mandatoryRevocationReason?: string | null; changeFromThesisId?: string | null; changeFromFileVersion?: number | null; changeFromTitle?: string | null }
type Workspace = {
  admission: { id: string; reference: string; fullName: string; program: string; status: string; supervisorName?: string }
  isAdmin: boolean; actorId: string; delegated: boolean; canDelegate: boolean; canReview: boolean
  suggestions: Offer[]; requests: TitleRequest[]
  canAssignMandatory: boolean; canRevokeMandatory: boolean
  research?: { id: string; title: string; status: string; fileVersion: number; downloadUrl?: string | null } | null
  canApproveUploadedChange?: boolean
  offerScope: { changeFromThesisId: string | null; changeFromFileVersion: number | null; changeFromTitle: string | null } | null
}

export function StaffThesisTitles({ admissionId }: { admissionId?: string }) {
  const { toast } = useToast()
  const [reference, setReference] = useState('')
  const [query, setQuery] = useState('')
  const [reload, setReload] = useState(0)
  const [data, setData] = useState<Workspace | null>(null)
  const [loadedKey, setLoadedKey] = useState('')
  const [error, setError] = useState('')
  const [title, setTitle] = useState('')
  const [reason, setReason] = useState('')
  const [policyReference, setPolicyReference] = useState('')
  const [policyConfirmed, setPolicyConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const lookup = admissionId ? 'admissionId=' + encodeURIComponent(admissionId) : query ? 'reference=' + encodeURIComponent(query) : ''
  const key = lookup + ':' + reload
  const loading = Boolean(lookup) && loadedKey !== key
  const workspace = loading ? null : data
  useEffect(() => {
    if (!lookup) return
    let cancelled = false
    api<Workspace>('/api/supervisor/thesis-titles?' + lookup)
      .then(result => { if (!cancelled) { setData(result); setError('') } })
      .catch(err => { if (!cancelled) { setData(null); setError(err instanceof Error ? err.message : 'تعذر التحميل') } })
      .finally(() => { if (!cancelled) setLoadedKey(key) })
    return () => { cancelled = true }
  }, [lookup, key])

  async function act(action: string, fields: Record<string, unknown> = {}) {
    if (!workspace || busy) return
    setBusy(true)
    try {
      await api('/api/supervisor/thesis-titles', { method: 'POST', body: JSON.stringify({
        admissionId: workspace.admission.id, action, rationale: reason.trim(), ...fields,
      }) })
      setTitle(''); setReason(''); setPolicyReference(''); setPolicyConfirmed(false); setReload(value => value + 1)
      toast({ title: 'تم حفظ إجراء العنوان' })
    } catch (err) {
      toast({ title: 'تعذر حفظ الإجراء', description: err instanceof Error ? err.message : 'أعد المحاولة', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  const labels: Record<string, string> = {
    OFFERED: 'مقترح اختياري', ACCEPTED: 'اختاره الطالب', WITHDRAWN: 'مسحوب',
    PENDING: 'قيد المراجعة', APPROVED: 'معتمد', NEEDS_REVISION: 'يحتاج تعديلًا', REJECTED: 'مرفوض',
  }
  const active = workspace && ['SUPERVISOR_ASSIGNED', 'THESIS'].includes(workspace.admission.status)
  const latest = workspace?.requests[0]
  const sufficientReason = reason.trim().length >= 10
  return <Card className="border-[#0f2b46]/10" dir="rtl">
    <CardContent className="space-y-3 p-4 text-sm">
      <h3 className="font-black text-[#0f2b46]">اقتراح عناوين البحث والتفويض</h3>
      <p className="text-xs text-slate-600">المقترحات اختيارية ولا تعتمد عنوانًا أو تغيّر بحث الطالب. الاعتماد للمختص المخوّل فقط.</p>
      {!admissionId && <form className="space-y-2" onSubmit={event => {
        event.preventDefault()
        if (!reference.trim() || busy) return
        setQuery(reference.trim()); setTitle(''); setReason(''); setPolicyReference(''); setPolicyConfirmed(false); setReload(value => value + 1)
      }}>
        <Label htmlFor="staff-title-reference">رقم طلب الالتحاق</Label>
        <div className="flex gap-2">
          <Input id="staff-title-reference" value={reference} onChange={e => setReference(e.target.value)} maxLength={120} disabled={busy} />
          <Button type="submit" variant="outline" disabled={busy || !reference.trim()}>عرض التسجيل</Button>
        </div>
      </form>}
      {loading ? <p role="status">جارٍ تحميل التسجيل...</p> : error ? <p role="alert" className="text-red-700">{error}</p> : workspace && <>
        <p className="font-bold">{workspace.admission.fullName} — {workspace.admission.program}</p>
        <p className="text-xs">التسجيل: {workspace.admission.reference} · المشرف: {workspace.admission.supervisorName || 'غير معيّن'}</p>
        <p className="text-xs font-bold">تفويض المشرف باعتماد العنوان: {workspace.delegated ? 'نافذ' : 'غير ممنوح'}</p>
        {(workspace.isAdmin || active) && <>
          <Label htmlFor="staff-title-reason">سبب الإجراء أو ملاحظات المراجعة</Label>
          <Textarea id="staff-title-reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={1500} disabled={busy} placeholder="السبب (10 أحرف على الأقل للاقتراح والتفويض والسحب)" />
        </>}
        {workspace.isAdmin && (workspace.delegated || (workspace.canDelegate && active)) && <Button variant="outline" size="sm" type="button" disabled={busy || !sufficientReason}
          onClick={() => void act('SET_DELEGATION', { enabled: !workspace.delegated })}>
          {workspace.delegated ? 'سحب تفويض الاعتماد' : 'تفويض المشرف باعتماد العنوان'}
        </Button>}
        {active && workspace.offerScope && !isMandatoryThesisTitle(latest) && <div className="space-y-2 border-t pt-3">
          <Label htmlFor="staff-title">{workspace.offerScope.changeFromThesisId ? 'اقتراح تغيير اختياري لعنوان البحث المرفوع' : 'عنوان اختياري مقترح لهذا الطالب'}</Label>
          {workspace.offerScope.changeFromThesisId && <p className="text-xs text-amber-800">يخص هذا المقترح النسخة {workspace.offerScope.changeFromFileVersion} من «{workspace.offerScope.changeFromTitle}». لا يغيّر البحث أو يوقفه بمجرد إرساله.</p>}
          <Input id="staff-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={260} disabled={busy} />
          <Button type="button" size="sm" disabled={busy || !title.trim() || !sufficientReason} onClick={() => void act('SUGGEST', { title: title.trim(), ...(workspace.offerScope?.changeFromThesisId ? { postUploadChange: true, thesisId: workspace.offerScope.changeFromThesisId, fileVersion: workspace.offerScope.changeFromFileVersion } : {}) })}>إرسال المقترح الاختياري</Button>
        </div>}
        {(workspace.canAssignMandatory || workspace.canRevokeMandatory || isMandatoryThesisTitle(latest)) && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="font-bold text-amber-900">استثناء: قرار أكاديمي بعنوان إلزامي</p>
          {isMandatoryThesisTitle(latest) && latest && <>
            <p>{latest.proposedTitle} — مرجع القرار: {latest.mandatoryPolicyRef}</p>
            <p className="text-xs">السبب: {latest.rationale}</p>
            {workspace.canRevokeMandatory && <Button type="button" variant="outline" size="sm" disabled={busy || !sufficientReason} onClick={() => void act('REVOKE_MANDATORY', { requestId: latest.id })}>إلغاء الإلزام مع حفظ الاعتماد</Button>}
          </>}
          {workspace.canAssignMandatory && <>
            <p className="text-xs text-amber-900">لا تستخدم هذا الإجراء إلا عند وجود قرار أكاديمي نافذ يجيز الإلزام لهذا التسجيل. اكتب العنوان والسبب في الحقول أعلاه، ثم وثّق المرجع.</p>
            <Label htmlFor="mandatory-title-policy">مرجع قرار الجهة الأكاديمية المختصة</Label>
            <Input id="mandatory-title-policy" value={policyReference} onChange={event => { setPolicyReference(event.target.value); setPolicyConfirmed(false) }} maxLength={240} disabled={busy} />
            <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={policyConfirmed} onChange={event => setPolicyConfirmed(event.target.checked)} disabled={busy} />أؤكد صدور قرار أكاديمي معتمد يجيز إلزام هذا الطالب بهذا العنوان.</label>
            <Button type="button" variant="outline" size="sm" disabled={busy || !sufficientReason || title.trim().length < 5 || policyReference.trim().length < 3 || !policyConfirmed}
              onClick={() => void act('ASSIGN_MANDATORY', { title: title.trim(), policyReference: policyReference.trim(), policyConfirmed })}>تسجيل القرار الإلزامي واعتماد العنوان</Button>
          </>}
        </div>}
        <div className="space-y-2 border-t pt-3">
          <p className="font-bold">المقترحات الخاصة بهذا التسجيل</p>
          {!workspace.suggestions.length && <p className="text-xs text-slate-500">لا توجد مقترحات.</p>}
          {workspace.suggestions.map(item => <div key={item.id} className="space-y-1 rounded-lg border p-2 text-xs">
            <p className="font-bold">{item.title} · {labels[item.status] || item.status}</p>
            <p>{item.proposedByName} — {item.rationale}</p>
            {item.changeFromThesisId && <p className="text-xs text-amber-800">مقترح للنسخة {item.changeFromFileVersion} من «{item.changeFromTitle}»{item.status === 'OFFERED' && (workspace.offerScope?.changeFromThesisId !== item.changeFromThesisId || workspace.offerScope?.changeFromFileVersion !== item.changeFromFileVersion || workspace.offerScope?.changeFromTitle !== item.changeFromTitle) ? ' — النسخة لم تعد متاحة للاختيار' : ''}</p>}
            {active && item.status === 'OFFERED' && (workspace.isAdmin || item.proposedById === workspace.actorId) && <Button type="button" size="sm" variant="outline" disabled={busy || !sufficientReason} onClick={() => void act('WITHDRAW', { suggestionId: item.id })}>سحب المقترح</Button>}
          </div>)}
        </div>
        <div className="space-y-2 border-t pt-3">
          <p className="font-bold">طلبات اعتماد العنوان</p>
          {!latest && <p className="text-xs text-slate-500">لم يقدم الطالب طلبًا.</p>}
          {workspace.requests.map(item => <div key={item.id} className="space-y-1 rounded-lg border p-2 text-xs">
            <p className="font-bold">{item.proposedTitle} · {labels[item.status] || item.status}</p>
            <p>{item.rationale}</p>{item.adminNote && <p>القرار: {item.adminNote}</p>}
            {item.changeFromThesisId && <div className="space-y-1 text-amber-800">
              <p>تغيير بعد الرفع: من «{item.changeFromTitle}» — النسخة {item.changeFromFileVersion}. اعتماد الطلب يؤرشف الملف والخطة ويعيد فتح الخطة الجديدة.</p>
              {item.status === 'PENDING' && item.id === latest?.id && (workspace.canApproveUploadedChange && workspace.research?.downloadUrl ? <a className="font-bold underline" href={workspace.research.downloadUrl} target="_blank" rel="noreferrer">مراجعة ملف النسخة المحددة قبل الاعتماد</a> : <p className="font-bold">تغيّرت النسخة أو حالة البحث. ارفض الطلب أو اطلب تعديله؛ لا يمكن اعتماده.</p>)}
            </div>}
            {item.mandatoryPolicyRef && <p>مرجع الإلزام: {item.mandatoryPolicyRef}{item.mandatoryRevokedAt ? ' — أُلغي الإلزام: ' + (item.mandatoryRevocationReason || '') : ' — نافذ'}</p>}
            {active && item.id === latest?.id && item.status === 'PENDING' && workspace.canReview && <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" disabled={busy || (Boolean(item.changeFromThesisId) && (!sufficientReason || !workspace.canApproveUploadedChange))} onClick={() => void act('REVIEW', { requestId: item.id, status: 'APPROVED', adminNote: reason.trim(), fileVersion: item.changeFromFileVersion })}>{item.changeFromThesisId ? 'اعتماد تغيير وأرشفة' : 'اعتماد'}</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy || !sufficientReason} onClick={() => void act('REVIEW', { requestId: item.id, status: 'NEEDS_REVISION', adminNote: reason.trim() })}>طلب تعديل</Button>
              <Button type="button" size="sm" variant="outline" disabled={busy || !sufficientReason} onClick={() => void act('REVIEW', { requestId: item.id, status: 'REJECTED', adminNote: reason.trim() })}>رفض مسبب</Button>
            </div>}
          </div>)}
          {(!active || !workspace.offerScope || isMandatoryThesisTitle(latest)) ? (
            <p role="status" className="text-xs text-amber-800">
              {workspace.admission.status === 'SCHEDULED' || workspace.research?.status === 'SCHEDULED'
                ? 'لا يمكن اقتراح عنوان أو تغييره بعد جدولة المناقشة، حفاظًا على البحث المعتمد.'
                : isMandatoryThesisTitle(latest)
                  ? 'يوجد قرار أكاديمي ملزم بالعنوان؛ لا تتاح المقترحات الاختيارية ما دام نافذًا.'
                  : !active
                    ? 'حالة التسجيل الحالية لا تسمح باقتراح عنوان جديد.'
                    : 'مرحلة البحث الحالية لا تسمح باقتراح تغيير للعنوان.'}
            </p>
          ) : !workspace.canReview && <p className="text-xs text-amber-800">يمكنك اقتراح عنوان اختياري، لكن اعتماد الطلب يحتاج تفويضًا من الإدارة.</p>}
        </div>
      </>}
    </CardContent>
  </Card>
}
