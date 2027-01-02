'use client'

import { api } from '@/lib/store'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAdminActionDialog } from './AdminActionDialog'
import {
  Loader2, CheckCircle2, XCircle, Pencil, ShieldAlert, Camera, Bot,
  MessageSquareWarning, ClipboardCheck, AlertTriangle, Trash2, RefreshCw,
} from 'lucide-react'

const TYPE_AR: Record<string, string> = { MCQ: 'اختيار', TF: 'صح/خطأ', SHORT: 'إجابة قصيرة', ESSAY: 'مقالي' }
const SKILL_AR: Record<string, string> = { UNDERSTAND: 'فهم', APPLY: 'تطبيق', ANALYZE: 'تحليل', EVALUATE: 'تقييم' }
const DIFFICULTY_AR: Record<string, string> = { EASY: 'سهل', MEDIUM: 'متوسط', ADVANCED: 'متقدم' }
const FULL_EXAM_TARGET = 80
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

// ============================================================
// 12.2 — حوار المراجعة البشرية للأسئلة المولدة (Human-in-the-loop)
// ============================================================

interface DistractorRationale {
  optionIndex: number
  option: string
  reason: string
}

interface ReviewQuestion {
  id: string
  order: number
  type: string
  text: string
  options: string[] | null
  correctAnswer: string | null
  modelAnswer: string | null
  sourceEvidence?: string | null
  sourceBookTitle?: string | null
  sourceChapter?: string | null
  sourceLocator?: string | null
  cognitiveSkill?: string | null
  difficulty?: string | null
  correctRationale?: string | null
  distractorRationales?: Array<DistractorRationale | string>
  distractorRationaleIssues?: string[]
  qualityFlags?: string[]
  reviewNotes?: string | null
  points: number
  status: string
}

interface QuestionDraft {
  text: string
  options: string[]
  correctAnswer: string
  modelAnswer: string
  sourceEvidence: string
  sourceBookTitle: string
  sourceChapter: string
  sourceLocator: string
  cognitiveSkill: string
  difficulty: string
  correctRationale: string
  distractorRationales: DistractorRationale[]
  qualityFlags: string[]
  reviewNotes: string
  points: number
}

export function QuestionReviewDialog({
  examId,
  examTitle,
  open,
  onClose,
  onPublished,
  initialCognitiveOverride,
}: {
  examId: string
  examTitle: string
  open: boolean
  onClose: () => void
  onPublished: (exam?: { id: string; status: string; totalPoints?: number | null; durationMin?: number | null }) => void | Promise<void>
  initialCognitiveOverride?: { message: string; details?: string[] }
}) {
  const { toast } = useToast()
  const [questions, setQuestions] = useState<ReviewQuestion[]>([])
  const [loading, setLoading] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<QuestionDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [academicBackfillMessage, setAcademicBackfillMessage] = useState('')
  const [academicBackfillSourceMessage, setAcademicBackfillSourceMessage] = useState('')
  const [filter, setFilter] = useState<'ALL' | 'PENDING_REVIEW' | 'PUBLISHED' | 'REJECTED'>('ALL')
  const [examGeneratedBy, setExamGeneratedBy] = useState<string | null>(null)
  const [cognitiveOverride, setCognitiveOverride] = useState<null | { message: string; details: string[]; reason: string }>(() => initialCognitiveOverride ? { message: initialCognitiveOverride.message, details: initialCognitiveOverride.details || [], reason: '' } : null)
  const [rationaleOverride, setRationaleOverride] = useState<null | { scope: 'QUESTION' | 'EXAM'; questionId?: string; message: string; details: string[]; reason: string; includeCognitiveOverride?: boolean }>(null)
  const dialogContentRef = useRef<HTMLDivElement | null>(null)
  const { confirmAction, dialog: actionDialog } = useAdminActionDialog()

  const load = useCallback(async () => {
    if (!examId) return
    setLoading(true)
    try {
      const d = await api<{ exam?: { generatedBy?: string | null }; questions: ReviewQuestion[] }>(`/api/admin/program-exam-questions?examId=${examId}`)
      setExamGeneratedBy(d.exam?.generatedBy || null)
      setQuestions(d.questions)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }, [examId, toast])

  useEffect(() => {
    if (open) load()
  }, [open, load])

  const showCognitiveOverride = useCallback((message: string, details: string[]) => {
    setCognitiveOverride((prev) => ({ message, details, reason: prev?.reason || '' }))
    toast({ title: 'مطلوب سبب تجاوز', description: 'توزيع المهارات لا يطابق السياسة. اكتب سبب التجاوز في أعلى نافذة المراجعة ثم اضغط تأكيد التجاوز والنشر.' })
    window.setTimeout(() => { if (dialogContentRef.current) dialogContentRef.current.scrollTop = 0 }, 50)
  }, [toast])

  const showRationaleOverride = useCallback((scope: 'QUESTION' | 'EXAM', message: string, details: string[], options?: { questionId?: string; includeCognitiveOverride?: boolean; initialReason?: string }) => {
    setRationaleOverride((prev) => ({
      scope,
      questionId: options?.questionId,
      message,
      details,
      includeCognitiveOverride: options?.includeCognitiveOverride,
      reason: options?.initialReason || prev?.reason || '',
    }))
    toast({ title: 'مطلوب تعليل لاعتماد سؤال بتبرير متعارض', description: 'راجع سبب التناقض في أعلى نافذة المراجعة، ثم صحّح التبرير أو اكتب تعليلاً إدارياً (8 أحرف على الأقل).' })
    window.setTimeout(() => { if (dialogContentRef.current) dialogContentRef.current.scrollTop = 0 }, 50)
  }, [toast])

  const startEdit = (q: ReviewQuestion) => {
    const options = q.options || (q.type === 'TF' ? ['صح', 'خطأ'] : ['', '', '', ''])
    const correctAnswer = q.correctAnswer || '0'
    const fallbackWrongIndex = options.findIndex((_, i) => String(i) !== correctAnswer)
    const existingRationales: DistractorRationale[] = q.distractorRationales?.length
      ? q.distractorRationales.map((item, idx) => {
          if (typeof item === 'string') {
            const optionIndex = fallbackWrongIndex >= 0 ? fallbackWrongIndex : idx
            return { optionIndex, option: options[optionIndex] || '', reason: item }
          }
          return item
        })
      : options
          .map((option, i) => String(i) === correctAnswer ? null : ({
            optionIndex: i,
            option,
            reason: q.type === 'TF'
              ? 'هذا الحكم يخالف الدليل المحدد في الكتاب.'
              : 'هذا الخيار مشتت لأنه لا يطابق الدليل أو المهارة المطلوبة في السؤال.',
          }))
          .filter(Boolean) as DistractorRationale[]
    setEditing(q.id)
    setDraft({
      text: q.text,
      options,
      correctAnswer,
      modelAnswer: q.modelAnswer || '',
      sourceEvidence: q.sourceEvidence || '',
      sourceBookTitle: q.sourceBookTitle || '',
      sourceChapter: q.sourceChapter || '',
      sourceLocator: q.sourceLocator || '',
      cognitiveSkill: q.cognitiveSkill || 'UNDERSTAND',
      difficulty: q.difficulty || 'MEDIUM',
      correctRationale: q.correctRationale || '',
      distractorRationales: existingRationales,
      qualityFlags: q.qualityFlags?.length ? q.qualityFlags : ['SOURCE_GROUNDED'],
      reviewNotes: q.reviewNotes || '',
      points: q.points,
    })
  }

  const saveEdit = async (id: string) => {
    if (!draft) return
    const current = questions.find((q) => q.id === id)
    setBusy(true)
    try {
      await api('/api/admin/program-exam-questions', {
        method: 'PATCH',
        body: JSON.stringify({
          questionId: id,
          action: 'EDIT',
          text: draft.text,
          options: current?.type === 'TF' ? ['صح', 'خطأ'] : draft.options,
          correctAnswer: draft.correctAnswer,
          modelAnswer: draft.modelAnswer,
          sourceEvidence: draft.sourceEvidence,
          sourceBookTitle: draft.sourceBookTitle,
          sourceChapter: draft.sourceChapter,
          sourceLocator: draft.sourceLocator,
          cognitiveSkill: draft.cognitiveSkill,
          difficulty: draft.difficulty,
          correctRationale: draft.correctRationale,
          distractorRationales: draft.distractorRationales,
          qualityFlags: draft.qualityFlags,
          reviewNotes: draft.reviewNotes,
          points: draft.points,
        }),
      })
      setEditing(null)
      setDraft(null)
      await load()
      toast({ title: 'تم حفظ التعديل' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const act = async (questionId: string, action: 'APPROVE' | 'REJECT', overrideReason?: string) => {
    setBusy(true)
    try {
      await api('/api/admin/program-exam-questions', {
        method: 'PATCH',
        body: JSON.stringify({
          questionId,
          action,
          ...(overrideReason ? { overrideDistractorRationale: true, overrideReason } : {}),
        }),
      })
      if (rationaleOverride?.questionId === questionId) setRationaleOverride(null)
      setQuestions((prev) => prev.map((q) => (q.id === questionId ? { ...q, status: action === 'APPROVE' ? 'PUBLISHED' : 'REJECTED' } : q)))
      if (overrideReason) toast({ title: 'تم اعتماد السؤال بتعليل مسجّل في سجل التدقيق' })
    } catch (e: any) {
      const code = e?.code || e?.data?.code
      if (action === 'APPROVE' && e?.status === 409 && code === 'DISTRACTOR_RATIONALE_CONTRADICTION') {
        const details = Array.isArray(e?.data?.details) ? e.data.details : []
        showRationaleOverride('QUESTION', e.message || 'تبرير الخيارات الخاطئة يتعارض مع الإجابة الصحيحة.', details, { questionId })
        return
      }
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const deleteQuestion = async (q: ReviewQuestion) => {
    if (!(await confirmAction({ title: 'حذف سؤال من الامتحان', description: `سيتم حذف السؤال رقم ${q.order} نهائياً من هذا الامتحان.`, confirmLabel: 'حذف السؤال', tone: 'danger' }))) return
    setBusy(true)
    try {
      await api('/api/admin/program-exam-questions', {
        method: 'PATCH',
        body: JSON.stringify({ questionId: q.id, action: 'DELETE' }),
      })
      setQuestions((prev) => prev.filter((x) => x.id !== q.id).map((x, i) => ({ ...x, order: i + 1 })))
      toast({ title: 'تم حذف السؤال' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message || 'تعذر حذف السؤال', variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const nonRejectedCount = questions.filter((q) => q.status !== 'REJECTED').length

  const continueGeneration = async () => {
    if (!(await confirmAction({ title: 'استكمال أسئلة الامتحان', description: `هذا الامتحان فيه ${nonRejectedCount} سؤالاً فقط من ${FULL_EXAM_TARGET}. سيتم استكمال بقية الأسئلة من محتوى الكتب دون حذف الحالي.`, confirmLabel: 'متابعة الاستكمال', tone: 'warning' }))) return
    setBusy(true)
    try {
      const d = await api<{ ok?: boolean; error?: string; questionCount?: number; inserted?: number; status?: string }>('/api/admin/program-exams/generate', {
        method: 'POST',
        body: JSON.stringify({ examId, action: 'kick' }),
      })
      if (d.ok === false) throw new Error(d.error || 'تعذر استكمال التوليد')
      toast({
        title: 'تم تحريك استكمال الامتحان',
        description: `أصبح العدد ${d.questionCount ?? nonRejectedCount} سؤالاً، وستكمل صفحة الكتب بقية الدفعات إذا بقيت مفتوحة`,
      })
      await load()
      onPublished()
      if (d.status === 'GENERATING') onClose()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message || 'تعذر استكمال التوليد', variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const runAcademicBackfill = async () => {
    setBusy(true)
    try {
      setAcademicBackfillSourceMessage('')
      let remaining = nonRejectedCount
      let stagnant = 0
      for (let attempt = 0; attempt < 30; attempt++) {
        setAcademicBackfillMessage(`جارٍ الاستكمال... المتبقي: ${remaining}`)
        const d = await api<{ filled: number; remaining: number; done: boolean; locked?: boolean; unsourceable?: number; aiFailed?: number; error?: string }>(`/api/admin/program-exams/${examId}/academic-backfill`, { method: 'POST' })
        if (d.locked) throw new Error('استكمال البيانات الأكاديمية قيد التشغيل حالياً')
        stagnant = d.remaining >= remaining ? stagnant + 1 : 0
        remaining = d.remaining
        setAcademicBackfillSourceMessage(Number(d.unsourceable || 0) > 0 ? `${d.unsourceable} سؤال بلا مصدر قابل للربط، أعد سحب الامتحان من البنك` : '')
        setAcademicBackfillMessage(d.done || d.remaining === 0 ? 'اكتمل الاستكمال' : `جارٍ الاستكمال... المتبقي: ${d.remaining}`)
        if (stagnant >= 2 && !d.done && d.remaining > 0) setAcademicBackfillMessage(`توقف الاستكمال: ${d.unsourceable || 0} سؤال بلا مصدر قابل للربط، و ${d.aiFailed || 0} فشل الذكاء الاصطناعي بتعبئتها`)
        if (d.done || d.remaining === 0 || stagnant >= 2) {
          await load()
          onPublished()
          return
        }
        await wait(2000)
      }
      await load()
      onPublished()
    } catch (e: any) {
      setAcademicBackfillMessage(e.message || 'تعذر استكمال البيانات الأكاديمية')
      toast({ title: 'خطأ', description: e.message || 'تعذر استكمال البيانات الأكاديمية', variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const publish = async (overrideReason?: string, flags?: { overrideCognitivePolicy?: boolean; overrideDistractorRationale?: boolean }) => {
    if (examGeneratedBy !== 'QUESTION_BANK' && nonRejectedCount < FULL_EXAM_TARGET) {
      toast({
        title: 'الامتحان غير مكتمل',
        description: `لا يمكن النشر الآن: الموجود ${nonRejectedCount} من ${FULL_EXAM_TARGET} سؤال. استخدم استكمال التوليد أو إعادة البناء أولاً.`,
        variant: 'destructive',
      })
      return
    }
    const useCognitive = flags?.overrideCognitivePolicy ?? Boolean(overrideReason)
    const useRationale = flags?.overrideDistractorRationale ?? false
    setBusy(true)
    try {
      const d = await api<{ published: number; exam?: { id: string; status: string; totalPoints?: number | null; durationMin?: number | null } }>('/api/admin/program-exam-questions', {
        method: 'POST',
        body: JSON.stringify({
          examId,
          action: 'APPROVE_ALL',
          ...(overrideReason ? { overrideReason } : {}),
          ...(overrideReason && useCognitive ? { overrideCognitivePolicy: true } : {}),
          ...(overrideReason && useRationale ? { overrideDistractorRationale: true } : {}),
        }),
      })
      if (!d) throw new Error('لم يكتمل نشر الامتحان')
      setCognitiveOverride(null)
      setRationaleOverride(null)
      toast({ title: 'نُشر الامتحان', description: `${d.published} سؤالاً معتمداً — وصل إشعار للطلاب المتسجلين` })
      await onPublished(d.exam)
      onClose()
    } catch (e: any) {
      console.warn('[exam-publish-409]', e?.status, e?.code, e?.data)
      const code = e?.code || e?.data?.code
      if (e?.status === 409 && code === 'COGNITIVE_DISTRIBUTION_FAILED') {
        const details = Array.isArray(e?.data?.details) ? e.data.details : []
        const message = e.message || 'توزيع المستويات المعرفية غير مناسب للنشر.'
        showCognitiveOverride(message, details)
        return
      }
      if (e?.status === 409 && code === 'DISTRACTOR_RATIONALE_CONTRADICTION') {
        const details = Array.isArray(e?.data?.details) ? e.data.details : []
        const message = e.message || 'توجد أسئلة تحتوي على تناقض في تبرير الخيارات الخاطئة مع الإجابة الصحيحة.'
        showRationaleOverride('EXAM', message, details, { includeCognitiveOverride: useCognitive, initialReason: overrideReason })
        return
      }
      const details = Array.isArray(e?.data?.details) ? `\n${e.data.details.join('\n')}` : ''
      toast({ title: 'خطأ', description: `${e.message}${details}`.slice(0, 900), variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const pendingCount = questions.filter((q) => q.status === 'PENDING_REVIEW').length
  const academicMissingCount = questions.filter((q) =>
    q.status !== 'REJECTED' && (
      !String(q.sourceEvidence || '').trim() ||
      !String(q.sourceBookTitle || '').trim() ||
      !String(q.sourceLocator || '').trim() ||
      !String(q.cognitiveSkill || '').trim() ||
      !String(q.difficulty || '').trim() ||
      !String(q.correctRationale || '').trim() ||
      ((q.type === 'MCQ' || q.type === 'TF') && !(q.distractorRationales || []).length)
    ),
  ).length
  const shown = filter === 'ALL' ? questions : questions.filter((q) => q.status === filter)

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent ref={dialogContentRef} className="max-h-[92vh] max-w-3xl overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 font-black text-[#0f2b46]">
            <ClipboardCheck className="h-5 w-5 text-[#a8841a]" /> مراجعة أسئلة الامتحان قبل النشر
            <Badge className="bg-amber-100 text-[10px] text-amber-700 hover:bg-amber-100">{pendingCount} بانتظار المراجعة</Badge>
          </DialogTitle>
          <DialogDescription>
            {examTitle} — راجع الأسئلة المولّدة بالذكاء الاصطناعي: عدّل ما يلزم، اعتمد السليم، ارفض غير الملائم، أو احذف السؤال نهائياً. لا يرى الطالب إلا الأسئلة المعتمدة.
          </DialogDescription>
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
            <p className="mb-2 text-[11px] font-bold leading-relaxed text-amber-800">
الاستكمال يضيف أسئلة جديدة من بنك المعرفة V2 بعد التحقق من الكتاب، دون حذف الأسئلة السابقة أو مراجعاتها. راجع الأسئلة القديمة يدويًا إذا كانت تحتاج تعديلًا.
            </p>
            <div className="flex flex-wrap gap-2">
              {questions.length > 0 && nonRejectedCount < FULL_EXAM_TARGET && (
                <Button size="sm" variant="outline" onClick={continueGeneration} disabled={busy} className="border-orange-300 text-[10px] font-black text-orange-700 hover:bg-orange-100">
                  {busy ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                  استكمال بقية الامتحان ({nonRejectedCount}/{FULL_EXAM_TARGET})
                </Button>
              )}
              {academicMissingCount > 0 && (
                <Button size="sm" variant="outline" onClick={runAcademicBackfill} disabled={busy} className="border-blue-300 text-[10px] font-black text-blue-700 hover:bg-blue-100">
                  {busy ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                  استكمال البيانات الأكاديمية
                </Button>
              )}
            </div>
            {academicBackfillMessage && <p className="mt-2 text-[11px] font-bold text-blue-700">{academicBackfillMessage}</p>}
            {academicBackfillSourceMessage && <p className="mt-1 text-[11px] font-bold text-red-700">{academicBackfillSourceMessage}</p>}
          </div>
        </DialogHeader>

        {cognitiveOverride && (
          <div className="mb-3 space-y-4 rounded-xl border border-amber-200 bg-amber-50 p-3">
            <div>
              <h3 className="flex items-center gap-2 font-black text-[#0f2b46]"><AlertTriangle className="h-5 w-5 text-amber-500" />تجاوز توزيع المهارات المعرفية</h3>
              <p className="mt-1 text-sm font-bold leading-7 text-slate-600">{cognitiveOverride.message}</p>
            </div>
            {cognitiveOverride.details.length > 0 && <div className="rounded-xl bg-white/70 p-3 text-xs font-bold leading-6 text-amber-800">{cognitiveOverride.details.map((detail, index) => <p key={index}>• {detail}</p>)}</div>}
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-slate-700">سبب التجاوز الإداري</Label>
              <Textarea value={cognitiveOverride.reason} onChange={(e) => setCognitiveOverride((prev) => prev ? { ...prev, reason: e.target.value } : prev)} className="min-h-24 text-xs" placeholder="اكتب سبباً واضحاً لا يقل عن 8 أحرف..." />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="outline" onClick={() => setCognitiveOverride(null)} className="flex-1 font-black">إلغاء</Button>
              <Button onClick={() => publish(cognitiveOverride.reason.trim(), { overrideCognitivePolicy: true })} disabled={busy || cognitiveOverride.reason.trim().length < 8} className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">تأكيد التجاوز والنشر</Button>
            </div>
          </div>
        )}

        {rationaleOverride && (
          <div className="mb-3 space-y-4 rounded-xl border border-rose-200 bg-rose-50 p-3">
            <div>
              <h3 className="flex items-center gap-2 font-black text-[#0f2b46]"><AlertTriangle className="h-5 w-5 text-rose-600" />تنبيه تناقض تبرير المشتتات — اعتماد بتعليل</h3>
              <p className="mt-1 text-sm font-bold leading-7 text-slate-700">{rationaleOverride.message}</p>
            </div>
            {rationaleOverride.details.length > 0 && (
              <div className="rounded-xl bg-white/80 p-3 text-xs font-bold leading-6 text-rose-800">
                {rationaleOverride.details.map((detail, index) => <p key={index}>• {detail}</p>)}
              </div>
            )}
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-slate-700">تعليل الاعتماد الإداري (يُسجّل في سجل التدقيق)</Label>
              <Textarea
                value={rationaleOverride.reason}
                onChange={(e) => setRationaleOverride((prev) => prev ? { ...prev, reason: e.target.value } : prev)}
                className="min-h-24 text-xs"
                placeholder="اكتب تعليلاً واضحاً لا يقل عن 8 أحرف..."
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="outline" onClick={() => setRationaleOverride(null)} className="flex-1 font-black">إلغاء</Button>
              <Button
                onClick={() => {
                  const reason = rationaleOverride.reason.trim()
                  if (rationaleOverride.scope === 'QUESTION' && rationaleOverride.questionId) {
                    void act(rationaleOverride.questionId, 'APPROVE', reason)
                  } else {
                    void publish(reason, {
                      overrideCognitivePolicy: Boolean(rationaleOverride.includeCognitiveOverride),
                      overrideDistractorRationale: true,
                    })
                  }
                }}
                disabled={busy || rationaleOverride.reason.trim().length < 8}
                className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]"
              >
                {rationaleOverride.scope === 'QUESTION' ? 'تأكيد اعتماد السؤال بالتعليل' : 'تأكيد الاعتماد والنشر بالتعليل'}
              </Button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex h-32 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {(['ALL', 'PENDING_REVIEW', 'PUBLISHED', 'REJECTED'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`rounded-full px-3 py-1 text-[10px] font-black transition-colors ${
                    filter === f ? 'bg-[#0f2b46] text-[#e0b83a]' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  }`}
                >
                  {f === 'ALL' ? `الكل (${questions.length})` : f === 'PENDING_REVIEW' ? `معلّقة (${pendingCount})` : f === 'PUBLISHED' ? `معتمدة (${questions.filter((q) => q.status === 'PUBLISHED').length})` : `مرفوضة (${questions.filter((q) => q.status === 'REJECTED').length})`}
                </button>
              ))}
            </div>

            <div className="aact-scroll max-h-[52vh] space-y-3 overflow-y-auto pl-1">
              {shown.map((q) => (
                <div key={q.id} className={`rounded-xl border p-3.5 ${
                  q.status === 'PENDING_REVIEW' ? 'border-amber-200 bg-amber-50/40' :
                  q.status === 'REJECTED' ? 'border-red-100 bg-red-50/40 opacity-70' : 'border-emerald-100 bg-emerald-50/30'
                }`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#0f2b46] text-[10px] font-black text-[#e0b83a]">{q.order}</span>
                      <Badge variant="outline" className="border-[#c9a227]/40 text-[9px] font-bold text-[#a8841a]">{TYPE_AR[q.type]}</Badge>
                      <Badge variant="outline" className="border-slate-200 text-[9px] text-slate-500">{q.points} نقاط</Badge>
                      {q.cognitiveSkill && <Badge variant="outline" className="border-blue-200 text-[9px] text-blue-700">{SKILL_AR[q.cognitiveSkill] || q.cognitiveSkill}</Badge>}
                      {q.difficulty && <Badge variant="outline" className="border-purple-200 text-[9px] text-purple-700">{DIFFICULTY_AR[q.difficulty] || q.difficulty}</Badge>}
                      {q.sourceBookTitle && <Badge variant="outline" className="border-emerald-200 text-[9px] text-emerald-700">موثق بمصدر</Badge>}
                      {q.qualityFlags?.includes('OCR_DERIVED_SOURCE') && <Badge variant="outline" className="border-orange-200 bg-orange-50 text-[9px] text-orange-700">مصدر OCR – يحتاج مراجعة</Badge>}
                      <Badge className={`text-[9px] ${q.status === 'PENDING_REVIEW' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : q.status === 'REJECTED' ? 'bg-red-100 text-red-600 hover:bg-red-100' : 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100'}`}>
                        {q.status === 'PENDING_REVIEW' ? 'بانتظار المراجعة' : q.status === 'REJECTED' ? 'مرفوض' : 'معتمد'}
                      </Badge>
                    </div>
                    {editing !== q.id && (
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => startEdit(q)} className="h-7 px-2 text-slate-500 hover:bg-white" title="تعديل">
                          <Pencil className="h-3 w-3" />
                        </Button>
                        {q.status !== 'PUBLISHED' && (
                          <Button size="sm" variant="ghost" onClick={() => act(q.id, 'APPROVE')} disabled={busy} className="h-7 px-2 text-emerald-600 hover:bg-emerald-50" title="اعتماد">
                            <CheckCircle2 className="h-3 w-3" />
                          </Button>
                        )}
                        {q.status !== 'REJECTED' && (
                          <Button size="sm" variant="ghost" onClick={() => act(q.id, 'REJECT')} disabled={busy} className="h-7 px-2 text-red-500 hover:bg-red-50" title="رفض">
                            <XCircle className="h-3 w-3" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => deleteQuestion(q)} disabled={busy} className="h-7 px-2 text-red-600 hover:bg-red-50" title="حذف السؤال نهائياً">
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    )}
                  </div>

                  {editing === q.id && draft ? (
                    <div className="mt-2.5 space-y-2.5 rounded-lg bg-white p-3">
                      <div>
                        <Label className="text-[10px] font-black text-slate-600">نص السؤال</Label>
                        <Textarea value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} className="mt-1 min-h-16 text-xs" />
                      </div>
                      {q.type !== 'SHORT' && q.type !== 'ESSAY' && (
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">الخيارات + الإجابة الصحيحة</Label>
                          <div className="mt-1 space-y-1.5">
                            {draft.options.map((opt, i) => (
                              <div key={i} className="flex items-center gap-2">
                                <input
                                  type="radio"
                                  name={`correct-${q.id}`}
                                  checked={draft.correctAnswer === String(i)}
                                  onChange={() => setDraft({ ...draft, correctAnswer: String(i) })}
                                  className="h-3.5 w-3.5 accent-emerald-600"
                                  title="الإجابة الصحيحة"
                                />
                                <Input value={opt} onChange={(e) => { const o = [...draft.options]; o[i] = e.target.value; setDraft({ ...draft, options: o }) }} className="h-8 flex-1 text-xs" />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {(q.type === 'SHORT' || q.type === 'ESSAY') && (
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">الإجابة النموذجية (تُقاس عليها إجابات الطلاب)</Label>
                          <Textarea value={draft.modelAnswer} onChange={(e) => setDraft({ ...draft, modelAnswer: e.target.value })} className="mt-1 min-h-20 text-xs" />
                        </div>
                      )}

                      <div className="grid gap-2 md:grid-cols-2">
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">اسم الكتاب/المصدر</Label>
                          <Input value={draft.sourceBookTitle} onChange={(e) => setDraft({ ...draft, sourceBookTitle: e.target.value })} className="mt-1 h-8 text-xs" />
                        </div>
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">الفصل/المحور</Label>
                          <Input value={draft.sourceChapter} onChange={(e) => setDraft({ ...draft, sourceChapter: e.target.value })} className="mt-1 h-8 text-xs" placeholder="مثلاً: الفصل الثالث أو محور إدارة المخاطر" />
                        </div>
                      </div>
                      <div>
                        <Label className="text-[10px] font-black text-slate-600">المقطع أو موضع الدليل</Label>
                        <Textarea value={draft.sourceLocator} onChange={(e) => setDraft({ ...draft, sourceLocator: e.target.value })} className="mt-1 min-h-14 text-xs" />
                      </div>
                      <div>
                        <Label className="text-[10px] font-black text-slate-600">دليل السؤال من الكتاب</Label>
                        <Textarea value={draft.sourceEvidence} onChange={(e) => setDraft({ ...draft, sourceEvidence: e.target.value })} className="mt-1 min-h-16 text-xs" />
                      </div>
                      <div className="grid gap-2 md:grid-cols-2">
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">المهارة المقاسة</Label>
                          <Select value={draft.cognitiveSkill} onValueChange={(value) => setDraft({ ...draft, cognitiveSkill: value })}>
                            <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="UNDERSTAND">فهم</SelectItem>
                              <SelectItem value="APPLY">تطبيق</SelectItem>
                              <SelectItem value="ANALYZE">تحليل</SelectItem>
                              <SelectItem value="EVALUATE">تقييم</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">درجة الصعوبة</Label>
                          <Select value={draft.difficulty} onValueChange={(value) => setDraft({ ...draft, difficulty: value })}>
                            <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="EASY">سهل</SelectItem>
                              <SelectItem value="MEDIUM">متوسط</SelectItem>
                              <SelectItem value="ADVANCED">متقدم</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div>
                        <Label className="text-[10px] font-black text-slate-600">سبب صحة الإجابة / معيار قبولها</Label>
                        <Textarea value={draft.correctRationale} onChange={(e) => setDraft({ ...draft, correctRationale: e.target.value })} className="mt-1 min-h-16 text-xs" />
                      </div>
                      {(q.type === 'MCQ' || q.type === 'TF') && draft.distractorRationales.length > 0 && (
                        <div>
                          <Label className="text-[10px] font-black text-slate-600">سبب خطأ الخيارات الأخرى</Label>
                          <div className="mt-1 space-y-1.5">
                            {draft.distractorRationales.map((r, idx) => (
                              <div key={`${r.optionIndex}-${idx}`} className="rounded-lg border border-slate-100 bg-slate-50 p-2">
                                <p className="mb-1 text-[10px] font-black text-slate-500">الخيار {r.optionIndex + 1}: {r.option}</p>
                                <Textarea
                                  value={r.reason}
                                  onChange={(e) => {
                                    const next = [...draft.distractorRationales]
                                    next[idx] = { ...next[idx], reason: e.target.value }
                                    setDraft({ ...draft, distractorRationales: next })
                                  }}
                                  className="min-h-12 text-xs"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      <div>
                        <Label className="text-[10px] font-black text-slate-600">ملاحظات المراجعة البشرية</Label>
                        <Textarea value={draft.reviewNotes} onChange={(e) => setDraft({ ...draft, reviewNotes: e.target.value })} className="mt-1 min-h-14 text-xs" />
                      </div>

                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <Label className="text-[10px] font-black text-slate-600">النقاط</Label>
                          <Input type="number" min="1" max="50" value={draft.points} onChange={(e) => setDraft({ ...draft, points: Number(e.target.value) })} className="h-8 w-20 text-xs" />
                        </div>
                        <div className="flex gap-1.5">
                          <Button size="sm" onClick={() => saveEdit(q.id)} disabled={busy} className="h-8 bg-emerald-600 text-[10px] font-black text-white hover:bg-emerald-700">
                            <CheckCircle2 className="ml-1 h-3 w-3" /> حفظ
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => { setEditing(null); setDraft(null) }} className="h-8 text-[10px] font-bold">إلغاء</Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2 text-xs leading-relaxed text-[#0f2b46]">
                      <p className="font-bold">{q.text}</p>
                      {q.options && (
                        <ul className="mt-1.5 space-y-0.5 text-[11px] text-slate-600">
                          {q.options.map((o, i) => (
                            <li key={i} className={String(i) === q.correctAnswer ? 'font-black text-emerald-700' : ''}>
                              {String(i) === q.correctAnswer ? '✓ ' : '· '}{o}
                            </li>
                          ))}
                        </ul>
                      )}
                      {(q.sourceEvidence || q.sourceBookTitle || q.sourceLocator) && (
                        <div className="mt-1.5 rounded-lg bg-[#fffaf0] p-2 text-[10px] font-bold leading-5 text-[#a8841a]">
                          {q.sourceBookTitle && <p><strong>الكتاب:</strong> {q.sourceBookTitle}</p>}
                          {q.sourceChapter && <p><strong>الفصل/المحور:</strong> {q.sourceChapter}</p>}
                          {q.sourceLocator && <p><strong>الموضع:</strong> {q.sourceLocator}</p>}
                          {q.sourceEvidence && <p><strong>دليل السؤال:</strong> {q.sourceEvidence}</p>}
                        </div>
                      )}
                      {q.correctRationale && (
                        <p className="mt-1.5 rounded-lg bg-emerald-50 p-2 text-[10px] font-bold leading-5 text-emerald-700"><strong>سبب صحة الإجابة:</strong> {q.correctRationale}</p>
                      )}
                      {(q.distractorRationales?.length || 0) > 0 && (
                        <div className="mt-1.5 rounded-lg bg-red-50/70 p-2 text-[10px] font-bold leading-5 text-red-700">
                          <strong>سبب خطأ الخيارات الأخرى:</strong>
                          {q.distractorRationales!.map((r, i) => (
                            <p key={i}>
                              • {typeof r === 'string' ? r : `خيار ${(Number.isFinite(r.optionIndex) ? r.optionIndex : i) + 1}: ${r.reason}`}
                            </p>
                          ))}
                        </div>
                      )}
                      {(q.distractorRationaleIssues?.length || 0) > 0 && (
                        <div className="mt-1.5 rounded-lg border border-rose-300 bg-rose-50 p-2 text-[10px] font-bold leading-5 text-rose-800">
                          <strong className="flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600" />تناقض في تبرير المشتتات (يمكن التعديل أو الاعتماد بتعليل):</strong>
                          {q.distractorRationaleIssues!.map((issue, i) => <p key={i}>• {issue}</p>)}
                        </div>
                      )}
                      {q.modelAnswer && (
                        <p className="mt-1.5 line-clamp-2 text-[10px] text-slate-500"><strong>نموذج الإجابة:</strong> {q.modelAnswer}</p>
                      )}
                      {q.reviewNotes && (
                        <p className="mt-1.5 rounded-lg bg-slate-50 p-2 text-[10px] font-bold leading-5 text-slate-500"><strong>ملاحظات المراجعة:</strong> {q.reviewNotes}</p>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {shown.length === 0 && (
                <p className="py-8 text-center text-xs font-bold text-slate-400">لا توجد أسئلة في هذا التصنيف</p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
              <p className="text-[10px] font-bold text-slate-500">
                المعتمد: {questions.filter((q) => q.status === 'PUBLISHED').length} من {questions.length} — النشر يتطلب 80 سؤالاً موثقاً ومتنوعاً مع مهارة وصعوبة وتعليلات
              </p>
              <Button onClick={() => publish()} disabled={busy} className="bg-emerald-600 font-extrabold text-white hover:bg-emerald-700">
                {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="ml-2 h-4 w-4" />}
                اعتماد المعلّق ونشر الامتحان للطلاب
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
    {actionDialog}
    </>
  )
}

// ============================================================
// 12.2 — لوحة الاعتراضات على النتائج (مراجعة يدوية بشرية)
// ============================================================

interface Appeal {
  id: string
  kind: 'PROGRAM' | 'UNIT'
  student: { id: string; name: string; email: string }
  examTitle: string
  program: string
  semester: number
  passScore: number
  score: number | null
  finalScore: number | null
  passed: boolean | null
  appealStatus: string
  appealReason: string | null
  appealResponse: string | null
  appealedAt: string | null
  proctoring: { enabled: boolean; violations: number; log: { t: number; type: string }[]; snapshot: string | null }
  answers: {
    id: string
    order: number
    type: string
    questionText: string
    points: number
    studentAnswer: string | null
    modelAnswer: string | null
    awarded: number | null
    maxPoints: number | null
    aiFeedback: string | null
  }[]
}

export function AdminAppealsSection() {
  const { toast } = useToast()
  const [appeals, setAppeals] = useState<Appeal[]>([])
  const [loading, setLoading] = useState(true)
  const [active, setActive] = useState<Appeal | null>(null)
  const [finalScore, setFinalScore] = useState('')
  const [response, setResponse] = useState('')
  const [busy, setBusy] = useState(false)
  const [showSnapshot, setShowSnapshot] = useState(false)

  const load = useCallback(() => {
    api<{ appeals: Appeal[] }>('/api/admin/appeals')
      .then((d) => setAppeals(d.appeals))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const resolve = async () => {
    if (!active) return
    // الحقل الفارغ ليس صفراً: Number('')=0 صامتاً، فيُرفض قبل التحويل؛
    // الصفر الصريح المكتوب قرار أكاديمي مقبول.
    if (finalScore.trim() === '') {
      toast({ title: 'تنبيه', description: 'أدخل درجة نهائية من 0 إلى 100', variant: 'destructive' })
      return
    }
    const score = Number(finalScore)
    if (isNaN(score) || score < 0 || score > 100) {
      toast({ title: 'تنبيه', description: 'أدخل درجة نهائية من 0 إلى 100', variant: 'destructive' })
      return
    }
    if (!response.trim()) {
      toast({ title: 'تنبيه', description: 'اكتب رد المراجعة للطالب', variant: 'destructive' })
      return
    }
    setBusy(true)
    try {
      // محاولة حسم حقيقية واحدة: لا إعادة mutation تلقائية عند فقد
      // الرد؛ النتيجة تُصالح بقراءة السجل فقط. kind من القائمة
      // الرسمية يحسم الجدول ضد التباس المعرّف.
      const result = await api<{ ok?: boolean; finalScore?: number; notified?: boolean }>('/api/admin/appeals', {
        method: 'PATCH',
        retry: false,
        body: JSON.stringify({ attemptId: active.id, kind: active.kind, finalScore: score, response }),
      })
      if (result.ok !== true || typeof result.finalScore !== 'number' || !Number.isFinite(result.finalScore)) throw new Error('unconfirmed decision')
      // notified=true تعني أُنشئ صف إشعار للطالب فقط، لا أنه قرأه؛
      // وغيابها/فشلها لا يُدّعى معه إبلاغ.
      toast({
        title: 'تم حسم الاعتراض',
        description: result.notified === true
          ? `الدرجة النهائية ${result.finalScore}% — أُنشئ إشعار للطالب بالرد`
          : `الدرجة النهائية ${result.finalScore}% — لم يُثبت إشعار الطالب`,
      })
      setActive(null)
      load()
    } catch (e: any) {
      // فقد الرد أو 409 أو 5xx: نتيجة غير مؤكدة لا خطأ نهائي،
      // والمحاولة كانت واحدة. لا إعادة إرسال من هذا المسار؛ نقرأ
      // السجل الرسمي بالمعرّف والنوع ونعرض ما فيه كما هو.
      const unconfirmed = !e?.status || e.status >= 500 || e.status === 409
      if (!unconfirmed) {
        toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
        return
      }
      try {
        const { appeal } = await api<{ appeal: { kind: string; id: string; appealStatus: string; finalScore: number | null; appealResponse: string | null } }>(
          `/api/admin/appeals?attemptId=${encodeURIComponent(active.id)}&kind=${encodeURIComponent(active.kind)}`
        )
        if (appeal.id !== active.id || appeal.kind !== active.kind) throw new Error('mismatch')
        if (appeal.appealStatus === 'REVIEWED') {
          setActive({ ...active, appealStatus: 'REVIEWED', finalScore: appeal.finalScore, appealResponse: appeal.appealResponse })
          // حسم مختلف عمّا أُرسل لا يُنسب إلى هذه الضغطة.
          const grade = typeof appeal.finalScore === 'number' && Number.isFinite(appeal.finalScore) ? `${appeal.finalScore}%` : 'غير مثبتة في هذه القراءة'
          const sameDecision = appeal.finalScore === score && (appeal.appealResponse ?? '') === response.slice(0, 3000)
          toast(sameDecision
            ? {
                title: 'محفوظ في السجل الرسمي',
                description: `الاعتراض محسوم في السجل — الدرجة النهائية ${grade}، ولم يُكرَّر الإرسال. إشعار الطالب غير مثبت من هذه القراءة.`,
              }
            : {
                title: 'محسوم في السجل',
                description: `الاعتراض محسوم في السجل؛ الدرجة ${grade}، والقرار المرصود لا يطابق طلبك؛ لا يُنسب هذا الحسم إلى ضغطتك، ولم يُكرَّر الإرسال. إشعار الطالب غير مثبت من هذه القراءة.`,
              })
          load()
        } else if (appeal.appealStatus === 'PENDING') {
          toast({
            title: 'ما زال قيد المراجعة الآن',
            description: 'السجل الرسمي ما زال قيد المراجعة الآن؛ لا نؤكد أن قرارك لم يُحفظ، فتحقق من الحالة قبل إعادة المحاولة.',
            variant: 'destructive',
          })
        } else {
          throw new Error('mismatch')
        }
      } catch {
        toast({
          title: 'النتيجة غير مؤكدة',
          description: 'تعذّرت قراءة السجل الرسمي للتحقق؛ لا تعيد الإرسال قبل تحديث القائمة والتحقق من الحالة.',
          variant: 'destructive',
        })
      }
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <div className="flex h-32 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div>
  }

  const pending = appeals.filter((a) => a.appealStatus === 'PENDING')

  return (
    <Card className="border-[#0f2b46]/10">
      <CardContent className="p-5 sm:p-6">
        <h2 className="mb-1 flex items-center gap-2 text-sm font-black text-[#0f2b46]">
          <MessageSquareWarning className="h-4.5 w-4.5 text-[#a8841a]" />
          الاعتراضات على نتائج الامتحانات ({pending.length} قيد المراجعة اليدوية)
        </h2>
        <p className="mb-4 text-[11px] font-bold text-slate-500">
          وفقاً لنظام الامتحانات الذكي: اعتراض الطالب يوقف النتيجة الآلية وينقل القرار للمشرف البشري/الإدارة
        </p>

        {appeals.length === 0 ? (
          <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">لا توجد اعتراضات على النتائج</div>
        ) : (
          <div className="space-y-3">
            {appeals.map((a) => (
              <div key={`${a.kind}:${a.id}`} className="rounded-xl border border-slate-100 bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-xs font-extrabold text-[#0f2b46]">{a.student.name}</h3>
                      <Badge variant="outline" className="border-slate-200 text-[9px] text-slate-500">{a.program}</Badge>
                      <Badge className={a.appealStatus === 'PENDING' ? 'bg-amber-100 text-[9px] text-amber-700 hover:bg-amber-100' : 'bg-emerald-100 text-[9px] text-emerald-700 hover:bg-emerald-100'}>
                        {a.appealStatus === 'PENDING' ? 'قيد المراجعة' : `محسوم: ${a.finalScore}%`}
                      </Badge>
                      {a.proctoring.enabled && a.proctoring.violations > 0 && (
                        <Badge className="bg-red-100 text-[9px] text-red-600 hover:bg-red-100">
                          <ShieldAlert className="ml-1 h-2.5 w-2.5" /> {a.proctoring.violations} مخالفة مراقبة
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] font-bold text-slate-600">{a.examTitle} — النتيجة الآلية: {a.score}%</p>
                    <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500">«{a.appealReason}»</p>
                  </div>
                  <Button size="sm" onClick={() => { setActive(a); setFinalScore(String(Math.round(a.score || 0))); setResponse(''); }} className="shrink-0 bg-[#0f2b46] text-[10px] font-black text-[#e0b83a] hover:bg-[#12365c]">
                    {a.appealStatus === 'PENDING' ? 'مراجعة الاعتراض' : 'عرض التفاصيل'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* نافذة مراجعة الاعتراض */}
        <Dialog open={!!active} onOpenChange={(v) => !v && setActive(null)}>
          <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto" dir="rtl">
            <DialogHeader>
              <DialogTitle className="font-black text-[#0f2b46]">مراجعة اعتراض — {active?.student.name}</DialogTitle>
              <DialogDescription>{active?.examTitle} — النتيجة الآلية: {active?.score}% (حد النجاح {active?.passScore}%)</DialogDescription>
            </DialogHeader>

            {active && (
              <div className="space-y-4">
                {/* تقرير المراقبة الإلكترونية إن وُجد */}
                {active.proctoring.enabled && (
                  <div className={`rounded-xl p-3.5 ${active.proctoring.violations > 3 ? 'bg-red-50' : 'bg-slate-50'}`}>
                    <h4 className="flex items-center gap-1.5 text-[11px] font-black text-[#0f2b46]">
                      <ShieldAlert className={`h-4 w-4 ${active.proctoring.violations > 3 ? 'text-red-500' : 'text-slate-400'}`} />
                      تقرير المراقبة الإلكترونية — {active.proctoring.violations} مخالفة (تبديل نوافذ/خروج من الشاشة)
                    </h4>
                    {active.proctoring.log.length > 0 && (
                      <p className="mt-1.5 line-clamp-2 text-[10px] leading-relaxed text-slate-500" dir="ltr">
                        {active.proctoring.log.map((v, i) => new Date(v.t).toLocaleTimeString('en-GB') + ' ' + v.type).join(' | ')}
                      </p>
                    )}
                    {active.proctoring.snapshot && (
                      <Button size="sm" variant="outline" onClick={() => setShowSnapshot(true)} className="mt-2 h-7 border-slate-200 text-[10px] font-bold">
                        <Camera className="ml-1 h-3 w-3" /> عرض لقطة الكاميرا عند التسليم
                      </Button>
                    )}
                  </div>
                )}

                <div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/40 p-3.5">
                  <h4 className="text-[11px] font-black text-[#a8841a]">سبب الاعتراض</h4>
                  <p className="mt-1 text-[11px] leading-relaxed text-[#5c4d1a]">{active.appealReason}</p>
                </div>

                <div>
                  <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-black text-[#0f2b46]">
                    <Bot className="h-3.5 w-3.5 text-[#a8841a]" /> إجابات الطالب مقابل النموذجية ({active.answers.length} سؤالاً)
                  </h4>
                  <div className="aact-scroll max-h-64 space-y-2 overflow-y-auto pl-1">
                    {active.answers
                      .filter((ans) => (ans.studentAnswer && ans.studentAnswer.length > 2) || (ans.awarded ?? 0) < (ans.maxPoints ?? 0))
                      .slice(0, 30)
                      .map((ans) => (
                        <div key={ans.id} className="rounded-lg bg-slate-50 p-2.5 text-[10px] leading-relaxed">
                          <p className="font-extrabold text-[#0f2b46]">{ans.order}. {ans.questionText}</p>
                          <p className="mt-1 text-slate-600"><strong>إجابة الطالب:</strong> {ans.studentAnswer || '(بدون إجابة)'} — <strong>النقاط:</strong> {ans.awarded ?? 0}/{ans.maxPoints}</p>
                          {ans.modelAnswer && <p className="mt-0.5 line-clamp-2 text-slate-400"><strong>النموذجية:</strong> {ans.modelAnswer}</p>}
                        </div>
                      ))}
                  </div>
                </div>

                {active.appealStatus === 'PENDING' ? (
                  <>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs font-black">الدرجة النهائية (0-100)</Label>
                        <Input type="number" min="0" max="100" value={finalScore} onChange={(e) => setFinalScore(e.target.value)} />
                      </div>
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label className="text-xs font-black">رد المراجعة للطالب</Label>
                        <Textarea value={response} onChange={(e) => setResponse(e.target.value)} placeholder="اشرح قرارك النهائي وما تم تعديله..." className="min-h-16 text-xs" />
                      </div>
                    </div>
                    <Button onClick={resolve} disabled={busy} className="w-full bg-emerald-600 font-extrabold text-white hover:bg-emerald-700">
                      {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="ml-2 h-4 w-4" />}
                      حسم الاعتراض وإبلاغ الطالب
                    </Button>
                  </>
                ) : (
                  <div className="rounded-xl bg-emerald-50 p-3.5 text-[11px] leading-relaxed text-emerald-800">
                    <strong>تم الحسم — الدرجة النهائية: {active.finalScore}%</strong>
                    <p className="mt-1">{active.appealResponse}</p>
                  </div>
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* لقطة الكاميرا */}
        <Dialog open={showSnapshot} onOpenChange={setShowSnapshot}>
          <DialogContent className="max-w-md" dir="rtl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
                <Camera className="h-5 w-5 text-[#a8841a]" /> لقطة المراقبة عند التسليم
              </DialogTitle>
            </DialogHeader>
            {active?.proctoring.snapshot && (
              <img src={active.proctoring.snapshot} alt="لقطة كاميرا الطالب" className="w-full rounded-xl border" />
            )}
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  )
}
