'use client'

import type { ReactNode } from 'react'
import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

export interface TrackReadinessProgramItem {
  id: string
  titleAr: string
  academicReadinessStatus?: string
  registrationStatus?: string
  isCurriculumReady?: boolean
  aiTrack?: {
    applicantsCount: number
    enrolledCount: number
    financiallyReadyCount: number
    hasDemand: boolean
  }
  humanTrack?: {
    applicantsCount: number
    enrolledCount: number
    financiallyReadyCount: number
    launchEligibleCount: number
    availableSeats: number | null
    planStatus: string
    teachingMode: string | null
    deferredEnrollmentEnabled: boolean
    hasSupervisor: boolean
    supervisorName: string | null
    planReady: boolean
    upcomingCohortsCount: number
    hasDemand: boolean
  }
}

const PLAN_STATUS_LABEL: Record<string, string> = {
  NONE: 'لا توجد خطة بعد',
  DRAFT: 'خطة مسودة',
  UNDER_REVIEW: 'خطة قيد المراجعة',
  APPROVED: 'خطة معتمدة',
  ARCHIVED: 'خطة مؤرشفة',
}

const TEACHING_MODE_LABEL: Record<string, string> = {
  SELF_STUDY: 'تعليم ذاتي',
  HUMAN_LED: 'محاضر بشري',
  HYBRID: 'محاضر بشري + ذكاء اصطناعي',
}

export default function AdminQualityTrackReadinessTabs({
  items,
  aiContent,
}: {
  items: TrackReadinessProgramItem[]
  aiContent: ReactNode
}) {
  const [readinessTrackTab, setReadinessTrackTab] = useState<'ai' | 'human'>('ai')

  const { aiItems, humanItems, aiTotals, humanTotals } = useMemo(() => {
    const ai = items.filter((item) => (item.aiTrack ? item.aiTrack.hasDemand : true))
    const human = items
      .filter((item) => Boolean(item.humanTrack?.hasDemand))
      .sort(
        (a, b) =>
          (b.humanTrack?.applicantsCount ?? 0) - (a.humanTrack?.applicantsCount ?? 0) ||
          a.titleAr.localeCompare(b.titleAr, 'ar'),
      )
    return {
      aiItems: ai,
      humanItems: human,
      aiTotals: {
        programs: ai.length,
        applicants: ai.reduce((sum, i) => sum + (i.aiTrack?.applicantsCount ?? 0), 0),
        financiallyReady: ai.reduce((sum, i) => sum + (i.aiTrack?.financiallyReadyCount ?? 0), 0),
        enrolled: ai.reduce((sum, i) => sum + (i.aiTrack?.enrolledCount ?? 0), 0),
      },
      humanTotals: {
        programs: human.length,
        applicants: human.reduce((sum, i) => sum + (i.humanTrack?.applicantsCount ?? 0), 0),
        financiallyReady: human.reduce((sum, i) => sum + (i.humanTrack?.financiallyReadyCount ?? 0), 0),
        launchEligible: human.reduce((sum, i) => sum + (i.humanTrack?.launchEligibleCount ?? 0), 0),
      },
    }
  }, [items])

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="مسارات تجهيز البرامج"
        className="flex flex-wrap gap-2 rounded-2xl border border-[#0f2b46]/10 bg-white p-2 shadow-sm"
      >
        <button
          type="button"
          role="tab"
          id="quality-track-tab-ai"
          aria-selected={readinessTrackTab === 'ai'}
          aria-controls="quality-track-panel-ai"
          onClick={() => setReadinessTrackTab('ai')}
          className={`flex flex-1 min-w-[200px] items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-right text-xs font-black transition ${
            readinessTrackTab === 'ai'
              ? 'bg-[#0f2b46] text-[#f5f0e1] shadow-sm'
              : 'bg-slate-50 text-[#0f2b46] hover:bg-slate-100'
          }`}
        >
          <span>التسجيل بالذكاء الاصطناعي</span>
          <Badge
            className={
              readinessTrackTab === 'ai'
                ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#c9a227]'
                : 'bg-amber-100 text-amber-800 hover:bg-amber-100'
            }
          >
            {aiTotals.programs} برنامج · {aiTotals.applicants} طالب
          </Badge>
        </button>

        <button
          type="button"
          role="tab"
          id="quality-track-tab-human"
          aria-selected={readinessTrackTab === 'human'}
          aria-controls="quality-track-panel-human"
          onClick={() => setReadinessTrackTab('human')}
          className={`flex flex-1 min-w-[200px] items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-right text-xs font-black transition ${
            readinessTrackTab === 'human'
              ? 'bg-[#0f2b46] text-[#f5f0e1] shadow-sm'
              : 'bg-slate-50 text-[#0f2b46] hover:bg-slate-100'
          }`}
        >
          <span>التسجيل بمحاضر بشري</span>
          <Badge
            className={
              readinessTrackTab === 'human'
                ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#c9a227]'
                : 'bg-sky-100 text-sky-800 hover:bg-sky-100'
            }
          >
            {humanTotals.programs} برنامج · {humanTotals.applicants} طالب
          </Badge>
        </button>
      </div>

      {readinessTrackTab === 'ai' ? (
        <div
          id="quality-track-panel-ai"
          role="tabpanel"
          aria-labelledby="quality-track-tab-ai"
          className="space-y-4"
        >
          <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-amber-100 bg-white p-3 font-black text-[#0f2b46]">
              برامج مسار الذكاء الاصطناعي: {aiTotals.programs}
            </div>
            <div className="rounded-xl border border-amber-100 bg-white p-3 font-black text-slate-700">
              المتقدمون المميزون: {aiTotals.applicants}
            </div>
            <div className="rounded-xl border border-amber-100 bg-white p-3 font-black text-emerald-800">
              الجاهزون مالياً: {aiTotals.financiallyReady}
            </div>
            <div className="rounded-xl border border-amber-100 bg-white p-3 font-black text-sky-800">
              المسجلون الفعليون: {aiTotals.enrolled}
            </div>
          </div>
          {aiContent}
        </div>
      ) : (
        <div
          id="quality-track-panel-human"
          role="tabpanel"
          aria-labelledby="quality-track-tab-human"
          className="space-y-4"
        >
          <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-sky-100 bg-white p-3 font-black text-[#0f2b46]">
              برامج المسار البشري: {humanTotals.programs}
            </div>
            <div className="rounded-xl border border-sky-100 bg-white p-3 font-black text-slate-700">
              المتقدمون المميزون: {humanTotals.applicants}
            </div>
            <div className="rounded-xl border border-sky-100 bg-white p-3 font-black text-emerald-800">
              الجاهزون مالياً: {humanTotals.financiallyReady}
            </div>
            <div className="rounded-xl border border-sky-100 bg-white p-3 font-black text-sky-800">
              المؤهلون للإطلاق: {humanTotals.launchEligible}
            </div>
          </div>

          <Card className="border-sky-200 bg-sky-50/40">
            <CardContent className="p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-[#0f2b46]">جاهزية المسار البشري والدفعات للبرامج المطلوبة</h3>
                  <p className="mt-1 text-[11px] font-bold text-slate-500">
                    يعرض البرامج التي اختار طلابها الدراسة بمحاضر بشري — بما فيها البرامج التي لم تُنشأ لها خطة تعلم أو دفعة بعد — مع عدّاد فريد غير مكرر لكل طالب.
                  </p>
                </div>
                <Badge className="bg-sky-100 text-sky-800 hover:bg-sky-100">{humanItems.length} برنامج</Badge>
              </div>

              {humanItems.length === 0 ? (
                <p className="rounded-xl bg-white p-4 text-center text-xs font-bold text-slate-600">
                  لا توجد حالياً طلبات نشطة في مسار المحاضر البشري أو خطط تعلم بشرية.
                </p>
              ) : (
                <div className="space-y-4">
                  {humanItems.map((item) => {
                    const ht = item.humanTrack
                    const planLabel = PLAN_STATUS_LABEL[ht?.planStatus || 'NONE'] || ht?.planStatus || 'لا توجد خطة بعد'
                    const modeLabel = ht?.teachingMode ? (TEACHING_MODE_LABEL[ht.teachingMode] || ht.teachingMode) : 'غير محدد'
                    return (
                      <article key={item.id} className="rounded-2xl border border-sky-100 bg-white p-4 text-xs shadow-sm">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h4 className="text-sm font-black text-[#0f2b46]">{item.titleAr}</h4>
                            <p className="mt-1 font-bold text-slate-500">
                              الخطة: {planLabel} · نمط الخطة: {modeLabel} · المشرف: {ht?.supervisorName || 'غير معيّن بعد'}
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Badge className={ht?.planReady ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-100' : 'bg-amber-100 text-amber-800 hover:bg-amber-100'}>
                              {ht?.planReady ? 'جاهز لاستقبال الدفعات' : 'يحتاج تجهيز الخطة/المشرف'}
                            </Badge>
                            <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">
                              دفعات قادمة: {ht?.upcomingCohortsCount ?? 0}
                            </Badge>
                          </div>
                        </div>

                        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-700">
                            متقدمو المسار البشري: {ht?.applicantsCount ?? 0}
                          </div>
                          <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-emerald-800">
                            الجاهزون مالياً: {ht?.financiallyReadyCount ?? 0}
                          </div>
                          <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-sky-800">
                            المؤهلون للإطلاق: {ht?.launchEligibleCount ?? 0}
                          </div>
                          <div className="rounded-xl bg-[#f8fafc] p-3 font-black text-slate-700">
                            المقاعد المتاحة: {ht?.availableSeats != null ? ht.availableSeats : 'غير محدد بسقف'}
                          </div>
                        </div>

                        <div className="mt-4 flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            className="bg-[#0f2b46] text-xs font-black text-[#f5f0e1] hover:bg-[#12365c]"
                            onClick={() =>
                              window.dispatchEvent(
                                new CustomEvent('aact-admin-tab', { detail: { tab: 'learning-plans', programId: item.id } }),
                              )
                            }
                          >
                            إدارة الخطة والدفعات
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-[#c9a227] text-xs font-black text-[#a8841a]"
                            onClick={() =>
                              window.dispatchEvent(
                                new CustomEvent('aact-admin-tab', { detail: { tab: 'books', programId: item.id, section: 'books', subSection: 'add' } }),
                              )
                            }
                          >
                            ملفات ومنهج البرنامج
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}
