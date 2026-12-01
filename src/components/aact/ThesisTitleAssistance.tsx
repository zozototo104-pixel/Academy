'use client'

import { useState } from 'react'
import { api } from '@/lib/store'
import type { AssistedThesisTitle } from '@/lib/thesis-title-assistance'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export function ThesisTitleAssistance({ admissionId, disabled, onChoose }: {
  admissionId: string
  disabled: boolean
  onChoose: (topic: AssistedThesisTitle) => void
}) {
  const [open, setOpen] = useState(false)
  const [interests, setInterests] = useState('')
  const [topics, setTopics] = useState<AssistedThesisTitle[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function generate() {
    if (disabled || busy || interests.trim().length < 5 || interests.trim().length > 600) return
    setBusy(true); setError(''); setTopics([])
    try {
      const response = await api<{ topics: AssistedThesisTitle[] }>('/api/thesis/topics/assist', {
        method: 'POST', body: JSON.stringify({ admissionId, interests: interests.trim() }),
      })
      setTopics(response.topics)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذرت المساعدة الذكية. يمكنك متابعة الاختيار يدويًا.')
    } finally { setBusy(false) }
  }

  return <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3" dir="rtl">
    <Button type="button" variant="outline" size="sm" aria-expanded={open} disabled={disabled || busy} onClick={() => setOpen(value => !value)}>
      {open ? 'إغلاق المساعدة الذكية' : 'ساعدني في اختيار عنوان البحث'}
    </Button>
    {open && <>
      <p className="text-xs text-slate-600">تستخدم المساعدة محتوى تخصصك واهتماماتك فقط، والنتائج اختيارية وغير معتمدة. لا تدخل بيانات شخصية أو سرية في خانة الاهتمامات.</p>
      <Label htmlFor="thesis-research-interests">اهتماماتك البحثية والمجال التطبيقي</Label>
      <Textarea id="thesis-research-interests" value={interests} onChange={event => {
        setInterests(event.target.value); setTopics([]); setError('')
      }} maxLength={600} rows={3} disabled={disabled || busy} placeholder="مثل: التحول الرقمي في المؤسسات الصغيرة أو أثر التدريب على جودة الأداء" />
      <Button type="button" size="sm" disabled={disabled || busy || interests.trim().length < 5} onClick={() => void generate()}>
        {busy ? 'جارٍ اقتراح العناوين...' : 'اقتراح عناوين مناسبة'}
      </Button>
      {error && <p role="alert" className="text-xs text-amber-800">{error} يمكنك متابعة اختيار العنوان يدويًا.</p>}
      {topics.length > 0 && <div className="space-y-2" aria-live="polite">
        {topics.map(topic => <div key={topic.title} className="space-y-1 rounded-lg border bg-white p-3 text-xs">
          <p className="font-bold text-[#0f2b46]">{topic.title}</p>
          <p>{topic.rationale}</p>
          <p>المنهجية المقترحة: {topic.methodology}</p>
          <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => onChoose(topic)}>استخدام العنوان في نموذج الاقتراح</Button>
        </div>)}
      </div>}
      <p className="text-xs text-slate-600">اختيار عنوان هنا يملأ النموذج فقط. راجعه وأضف سبب اختيارك ثم أرسله للاعتماد بالطريقة المعتادة.</p>
    </>}
  </div>
}
