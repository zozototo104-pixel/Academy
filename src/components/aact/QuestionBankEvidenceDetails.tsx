'use client'

import { useState } from 'react'
import { api } from '@/lib/store'
import { Button } from '@/components/ui/button'

import { normalizeDistractorRationaleEntries } from '@/lib/distractor-rationale-consistency'

type Evidence = {
  id: string
  sourceEvidence?: string | null
  sourceBookTitle?: string | null
  linkedBookTitle?: string | null
  sourceLocator?: string | null
  distractorRationales?: string | null
  distractorRationaleIssues?: string[]
  programExamCognitiveSkillAllowed?: boolean
  verifierCoverage?: 'content-only' | 'content-and-classification' | null
  verification?: {
    provider: string | null
    model: string | null
    verifiedAt: string | null
    reason: string | null
    pending: boolean
    pendingReason: string | null
  } | null
}

export function QuestionBankEvidenceDetails({ questionId }: { questionId: string }) {
  const [item, setItem] = useState<Evidence | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)

  async function toggle() {
    if (item) { setItem(null); return }
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      const result = await api<{ item: Evidence }>('/api/admin/question-bank/' + encodeURIComponent(questionId))
      if (result.item?.id !== questionId) throw new Error('Question detail mismatch')
      setItem(result.item)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  const verification = item?.verification
  const distractorEntries = item ? normalizeDistractorRationaleEntries(item.distractorRationales) : []
  return <div className="mt-2 min-w-0 space-y-2">
    <Button type="button" size="sm" variant="outline" aria-expanded={!!item} disabled={busy} onClick={toggle}>
      {busy ? 'جارٍ تحميل الدليل…' : item ? 'إخفاء تفاصيل الدليل' : 'عرض الدليل الكامل والتحقق'}
    </Button>
    {error && <p role="alert" className="text-red-700">تعذر تحميل تفاصيل الدليل. حاول مرة أخرى.</p>}
    {item && <div className="min-w-0 space-y-1 rounded-lg bg-slate-50 p-3 leading-6 [overflow-wrap:anywhere]">
      {item.sourceBookTitle ? <p><strong>المصدر المسجل:</strong> {item.sourceBookTitle}</p>
        : item.linkedBookTitle ? <p><strong>الكتاب المرتبط:</strong> {item.linkedBookTitle}</p> : null}
      {item.sourceLocator && <p><strong>موضع الدليل:</strong> {item.sourceLocator}</p>}
      {item.programExamCognitiveSkillAllowed === false && <p className="text-amber-800">هذه المهارة المعرفية لا تدخل في اختيار أسئلة امتحان البرنامج، حتى لو اعتمدت السؤال في البنك.</p>}
      <p className="whitespace-pre-wrap" dir="auto"><strong>الدليل العلمي الكامل:</strong> {item.sourceEvidence || 'لا يوجد دليل مسجل.'}</p>
      {distractorEntries.length > 0 && (
        <div className="rounded-md bg-white/80 p-2 text-xs text-slate-700">
          <p className="font-bold">تبرير الخيارات الخاطئة:</p>
          {distractorEntries.map((entry, idx) => <p key={idx}>• {entry.reason}</p>)}
        </div>
      )}
      {(item.distractorRationaleIssues?.length || 0) > 0 && (
        <div role="alert" className="rounded-md border border-rose-300 bg-rose-50 p-2 text-xs font-bold text-rose-800">
          <p>تناقض في تبرير المشتتات (يمكن التعديل أو الاعتماد بتعليل إداري):</p>
          {item.distractorRationaleIssues!.map((issue, idx) => <p key={idx}>• {issue}</p>)}
        </div>
      )}
      {verification ? <>
        {item.verifierCoverage === 'content-only' && <p>يشمل التدقيق السابق محتوى السؤال فقط. لم تُدقَّق المهارة والصعوبة.</p>}
        {item.verifierCoverage === 'content-and-classification' && <p>يشمل التدقيق محتوى السؤال والمهارة المعرفية والصعوبة.</p>}
        {verification.pending && <p><strong>التحقق معلّق</strong></p>}
        {(verification.provider || verification.model) && <p><strong>المحقق:</strong> {[verification.provider, verification.model].filter(Boolean).join(' · ')}</p>}
        {verification.verifiedAt && <p><strong>وقت التحقق:</strong> <bdi>{verification.verifiedAt}</bdi></p>}
        {verification.reason && <p className="whitespace-pre-wrap"><strong>سبب المحقق:</strong> {verification.reason}</p>}
        {verification.pendingReason && <p><strong>سبب التعليق:</strong> {verification.pendingReason}</p>}
      </> : <p>لا توجد تفاصيل تحقق آلية مسجلة.</p>}
    </div>}
  </div>
}
