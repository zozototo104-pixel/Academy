'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, useAppStore } from '@/lib/store'
import { useToast } from '@/hooks/use-toast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import { Loader2, RefreshCw } from 'lucide-react'

// Step 8 — monitoring dashboard for auto AI provider/model management.
// Arabic RTL. The monitoring read uses GET /api/admin/ai-monitoring (which makes
// no live provider calls); the toggle writes through the SAME
// PATCH /api/admin/system as the switch in AdminSystemTab, so a switch
// here is recorded in the AI_AUTO_MODE_TRANSITIONS log too — one source
// of truth (AI_AUTO_MODE_ENABLED), never a second toggle.

type CostTier = 'free' | 'paid' | 'unknown'
type ScoreComponents = {
  quality: number
  recentSuccess: number
  adherence: number
  latency: number
  quota: number
  cost: number
}
type Readiness = { state: 'READY' | 'PAYMENT_REQUIRED' | 'QUOTA' | 'UNAVAILABLE'; at: number; until: number; source: 'probe' | 'task' | 'health'; httpStatus?: number; reason?: string }
type MonitoringCandidate = {
  readiness?: Readiness
  qualified: boolean
  eligible: boolean
  provider: string
  model: string
  score: number | null
  components: ScoreComponents | null
  excludedReason: string | null
  costTier: CostTier
  balance: 'unknown'
  probe: { pass: boolean; latencyMs: number } | null
}
type MonitoringRanking = {
  retryAt?: string | null
  lastSuccess?: { provider: string; model: string; at: string; tier: CostTier; attempts: number; reason: string } | null
  purpose: string
  computedAt: string | null
  taskPreflightAt: string | null
  taskPreflightCurrent: boolean
  top: MonitoringCandidate | null
  candidates: MonitoringCandidate[]
}
type Transition = { at: string; from: 'auto' | 'manual'; to: 'auto' | 'manual' }
type FailoverRow = {
  id: string
  createdAt: string
  stage: string
  provider: string | null
  model: string | null
  success: boolean
  failureCategory: string | null
  fallbackUsed: boolean
  latencyMs: number | null
  bookId: string | null
  unitId: string | null
}
type AutoFailoverRow = {
  id: string
  createdAt: string
  provider: string
  model: string | null
  purpose: string | null
  failureKind: string
}
type NoModelPendingEvent = {
  purpose: string
  at: string
  updatedAt: string
  cause: 'PROVEN_EMPTY' | 'NEVER_COMPUTED'
  excludedReasons: string[]
  choice: 'STAY_AUTO' | null
  choiceAt: string | null
}
type MonitoringData = {
  mode: { auto: boolean; value: string }
  rankings: MonitoringRanking[]
  // Decision 3 (Haris 2026-11-24): null when nothing is pending.
  noQualifiedModel: {
    pending: true
    purposes: string[]
    firstSeenAt: string | null
    lastSeenAt: string | null
    lastPurpose: string
    events: NoModelPendingEvent[]
  } | null
  health: { provider: string; model: string; status: string; purposeScores?: Record<string, number> }[]
  routerState: { provider: string; type: string; model?: string | null; keyIndex?: number | null; until?: string | null; reason?: string | null }[]
  diagnostics: { activeProvider?: string | null; selectedProvider?: string; policy?: string; message?: string } | null
  lastRefresh: { lastProvider?: string; lastRunAt?: number; results?: Record<string, { discoveryOk: boolean; models: number; at: number; lastError?: string }> }
  lastCapabilityCheck: { at: string; providers: { provider: string; probedAt: string }[] } | null
  transitions: Transition[]
  failovers: FailoverRow[]
  autoFailovers: AutoFailoverRow[]
  voiceNote: string
}

const PURPOSE_LABELS: Record<string, string> = {
  CHAT: 'المحادثة',
  ANALYSIS: 'التحليل',
  GENERATION: 'التوليد',
  GRADING: 'التصحيح',
  VISION: 'الرؤية / OCR',
  LONG_CONTEXT: 'السياق الطويل',
  REVIEW: 'التدقيق',
}

function fmtDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  try {
    return new Intl.DateTimeFormat('ar', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value))
  } catch {
    return '—'
  }
}

const readinessLabels = {
  READY: ['دليل حديث للمهمة', 'bg-emerald-100 text-emerald-800'],
  PAYMENT_REQUIRED: ['يتطلب دفعًا', 'bg-rose-100 text-rose-800'],
  QUOTA: ['بلغ حدّ الاستخدام', 'bg-orange-100 text-orange-800'],
  UNAVAILABLE: ['غير متاح مؤقتًا', 'bg-slate-200 text-slate-800'],
  UNTESTED: ['لا دليل حديث لهذه المهمة', 'bg-amber-100 text-amber-800'],
}

const exclusionLabels: Record<string, string> = {
  COST_UNKNOWN: 'التكلفة غير مؤكدة',
  PAID_BLOCKED: 'الاستخدام المدفوع غير مفعّل',
  PAID_BUDGET_EXHAUSTED: 'الميزانية لا تكفي للحد الأدنى التقديري',
  READINESS_REQUIRED: 'لا يوجد دليل حديث لهذه المهمة',
  PREFLIGHT_FAILED: 'لم يجتز فحص المهمة الأحدث',
  NO_KEY: 'لا يوجد مفتاح مفعّل',
  GATEWAY_BLOCKED: 'البوابة غير مسموحة للطلبات العادية',
  QUOTA_COOLDOWN: 'الخيارات الحالية متوقفة مؤقتًا',
  HEALTH_SKIP: 'فشل فحص الصحة الأخير',
  MODEL_DEAD: 'النموذج غير متاح عند المزود',
  UNSUPPORTED_TEXT_MODEL: 'ليس نموذج نصوص',
}

const readinessReasonLabels: Record<string, string> = {
  PERMISSION_DENIED: 'رفض إذن: المفتاح أو الحساب غير مسموح له بهذا النموذج',
  FORBIDDEN: 'رفض 403 غير مفسّر من المزود',
  AUTH_REJECTED: 'مفتاح مرفوض',
  PAYMENT_REQUIRED: 'يتطلب دفعًا أو اشتراكًا',
  QUOTA: 'بلغ حدّ الاستخدام',
  NOT_FOUND: 'النموذج غير موجود عند المزود',
  TIMEOUT: 'انتهت مهلة الاتصال',
  PROVIDER_ERROR: 'خطأ عند المزود',
  UNAVAILABLE: 'تعذر الاتصال',
}

function readinessBadge(record?: Readiness) {
  const [label, style] = readinessLabels[record?.state || 'UNTESTED']
  return <Badge className={style}>{record?.reason === 'PERMISSION_DENIED' ? 'رفض إذن' : label}</Badge>
}

function costBadge(candidate: MonitoringCandidate) {
  // UNKNOWN honesty: an undocumented provider is NEVER labelled free.
  // Unknown-cost models get a distinct amber badge; FREE is green and
  // PAID is rose, so the three can never be confused at a glance.
  if (candidate.costTier === 'free') return <Badge className="bg-emerald-100 text-emerald-700">مصنف مجانيًا</Badge>
  if (candidate.costTier === 'paid') return <Badge className="bg-rose-100 text-rose-700">مدفوع</Badge>
  return <Badge className="bg-amber-100 text-amber-800">التكلفة غير معروفة</Badge>
}

type SweepOutcome = 'success' | 'cooldown' | 'unavailable' | 'nontext' | 'paid' | 'invalid' | 'unattempted'
type SweepRow = { provider: string; model: string; outcome: SweepOutcome }
const SWEEP_LABELS: Record<SweepOutcome, string> = {
  success: 'رد نصي ناجح', cooldown: 'تبريد (429)', unavailable: 'غير متاح / تعذر الفحص',
  nontext: 'غير نصي', paid: 'مدفوع أو يتطلب دفعاً', invalid: 'رد غير صالح للمحادثة', unattempted: 'لم يُحسم',
}

export function AdminAiMonitoring() {
  const { toast } = useToast()
  const [data, setData] = useState<MonitoringData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toggling, setToggling] = useState(false)
  const [acting, setActing] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const sweepLock = useRef(false)
  const sweepController = useRef<AbortController | null>(null)
  const [sweep, setSweep] = useState<{ actorId: string; total: number; rows: SweepRow[]; state: 'running' | 'done' | 'stopped' } | null>(null)
  const actorId = useAppStore(state => state.user?.id)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const d = await api<MonitoringData>('/api/admin/ai-monitoring')
      setData(d)
    } catch (e: any) {
      setError(e?.message || 'تعذر تحميل لوحة المراقبة')
    } finally {
      setLoading(false)
    }
  }, [])

  // Mount load: state is set only in the async callbacks (never
  // synchronously in the effect body) — the same shape as
  // AdminAiStageProfiles, so the react-hooks/set-state-in-effect rule
  // stays quiet. `load` above is for the refresh button / toggle.
  useEffect(() => {
    let cancelled = false
    api<MonitoringData>('/api/admin/ai-monitoring')
      .then((d) => { if (!cancelled) setData(d) })
      .catch((e: any) => { if (!cancelled) setError(e?.message || 'تعذر تحميل لوحة المراقبة') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => () => { sweepController.current?.abort() }, [])

  const sweepChatRanking = async () => {
    if (sweepLock.current || !data?.mode.auto || !actorId || useAppStore.getState().user?.id !== actorId) return
    const candidates = data.rankings.find(ranking => ranking.purpose === 'CHAT')?.candidates ?? []
    const groups = new Map<string, Set<string>>()
    for (const candidate of candidates) {
      if (!groups.has(candidate.provider)) groups.set(candidate.provider, new Set())
      groups.get(candidate.provider)!.add(candidate.model)
    }
    const total = [...groups.values()].reduce((sum, models) => sum + models.size, 0)
    if (!total) return
    sweepLock.current = true
    const controller = new AbortController()
    sweepController.current = controller
    const unsubscribe = useAppStore.subscribe(state => { if (state.user?.id !== actorId) controller.abort() })
    const rows: SweepRow[] = []
    setSweep({ actorId, total, rows: [], state: 'running' })
    let complete = false
    try {
      for (const [provider, names] of groups) {
        const models = [...names]
        for (let i = 0; i < models.length; i += 3) {
          if (controller.signal.aborted) return
          const batch = models.slice(i, i + 3)
          const reply = await api<{ ok: boolean; complete: boolean; results: SweepRow[] }>('/api/admin/system', {
            method: 'POST',
            signal: controller.signal,
            retry: false,
            body: JSON.stringify({ action: 'text-ai-check-ranking-batch', actorId, provider, models: batch }),
          })
          if (controller.signal.aborted) return
          if (!reply.ok || !Array.isArray(reply.results)) throw new Error('Invalid batch response')
          const seen = new Set<string>()
          for (const row of reply.results) {
            if (row.provider !== provider || !batch.includes(row.model) || seen.has(row.model) || !Object.hasOwn(SWEEP_LABELS, row.outcome)) throw new Error('Invalid batch result')
            seen.add(row.model)
          }
          rows.push(...reply.results)
          setSweep({ actorId, total, rows: [...rows], state: 'running' })
          if (!reply.complete || seen.size !== batch.length) throw new Error('Incomplete batch')
        }
      }
      complete = true
    } catch {
      // A lost response might already have consumed a provider call; never
      // resubmit or continue an uncertain sweep automatically.
    } finally {
      unsubscribe()
      if (!controller.signal.aborted) {
        setSweep({ actorId, total, rows: [...rows], state: complete ? 'done' : 'stopped' })
        await load()
      }
    }
  }

  // The dashboard toggle writes through the SAME PATCH as AdminSystemTab
  // (one source of truth: AI_AUTO_MODE_ENABLED), so the switch is
  // recorded in the transitions log by the server.
  const toggleAuto = async (next: boolean) => {
    setToggling(true)
    try {
      await api('/api/admin/system', {
        method: 'PATCH',
        body: JSON.stringify({ AI_AUTO_MODE_ENABLED: next ? '1' : '0' }),
      })
      toast({ title: next ? 'تم تفعيل الوضع التلقائي' : 'تم إيقاف الوضع التلقائي', description: 'سُجّل التبديل في سجل التبديلات أدناه.' })
      await load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e?.message || 'تعذر تغيير الوضع', variant: 'destructive' })
    } finally {
      setToggling(false)
    }
  }

  // Decision 3 (Haris 2026-11-24): the two choices on the no-model
  // notice. (a) Switch to manual through the SAME PATCH as the toggle
  // above, then resolve (delete) the pending events. (b) Stay on auto:
  // record the choice WITHOUT clearing pending — the banner stays until
  // a model qualifies and the hourly refresh clears it.
  const switchToManual = async () => {
    if (!data?.noQualifiedModel) return
    setActing(true)
    try {
      await api('/api/admin/system', {
        method: 'PATCH',
        body: JSON.stringify({ AI_AUTO_MODE_ENABLED: '0' }),
      })
      await api('/api/admin/ai-monitoring', { method: 'POST', body: JSON.stringify({ action: 'resolve' }) })
      toast({ title: 'تم إيقاف الوضع التلقائي', description: 'رجعت للترتيب اليدوي، وكمّل شغلك عادي.' })
      await load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e?.message || 'تعذر التبديل لليدوي', variant: 'destructive' })
    } finally {
      setActing(false)
    }
  }

  const stayOnAuto = async () => {
    const pending = data?.noQualifiedModel
    if (!pending) return
    setActing(true)
    try {
      for (const purpose of pending.purposes) {
        await api('/api/admin/ai-monitoring', { method: 'POST', body: JSON.stringify({ action: 'stay-auto', purpose }) })
      }
      toast({ title: 'تمام — بضل على التلقائي، وبفحص كل ساعة لحتى يلاقي نموذج.' })
      await load()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e?.message || 'تعذر تسجيل الاختيار', variant: 'destructive' })
    } finally {
      setActing(false)
    }
  }

  if (loading && !data) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-10 text-sm font-bold text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> جارٍ تحميل لوحة مراقبة الذكاء…
        </CardContent>
      </Card>
    )
  }

  if (error && !data) {
    return (
      <Card>
        <CardContent className="space-y-3 py-6">
          <p className="text-sm font-bold text-rose-600">{error}</p>
          <Button type="button" variant="outline" size="sm" onClick={load}>إعادة المحاولة</Button>
        </CardContent>
      </Card>
    )
  }

  const lastRefreshAt = data?.lastRefresh?.lastRunAt ? fmtDate(data.lastRefresh.lastRunAt) : 'لم يحدث بعد'
  const lastRefreshProvider = data?.lastRefresh?.lastProvider || '—'
  // Null-safe lists: the guards below read these locals, so TypeScript can
  // narrow them — `data` itself stays `MonitoringData | null` until loaded.
  const health = data?.health ?? []
  const routerState = data?.routerState ?? []
  const transitions = data?.transitions ?? []
  const failovers = data?.failovers ?? []
  const autoFailovers = data?.autoFailovers ?? []

  return (
    <div className="space-y-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-black text-slate-900">مراقبة الوضع التلقائي للمزودين والنماذج</h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            أي نموذج يخدم كل مهمة الآن، ولماذا اختير أو استُبعد، وحالة الصحة والحصة والتبريد — عرض الحالة المحفوظة دون اتصال؛ الفحص اليدوي وحده يختبر النماذج.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> تحديث
        </Button>
      </div>

      <Card>
        <CardContent className="space-y-2 py-4">
          <Button type="button" size="sm" data-testid="ai-chat-model-sweep" onClick={sweepChatRanking}
            disabled={!!sweep || loading || toggling || acting || !actorId || !data?.mode.auto || !data.rankings.some(r => r.purpose === 'CHAT' && r.candidates.length)}>
            فحص نماذج المحادثة
          </Button>
          <p className="text-xs text-slate-500">طلب نصي خفيف لكل نموذج متاح، دفعات متتابعة، دون تغيير إعدادات الدفع أو إعادة طلب غير محسوم.</p>
          {sweep && sweep.actorId === actorId && (
            <div role="status" className="space-y-1 text-xs" data-testid="ai-chat-sweep-results">
              <p>{sweep.state === 'running' ? 'جارٍ الفحص' : sweep.state === 'done' ? 'اكتمل الفحص' : 'توقف الفحص دون إعادة المحاولة'}: {sweep.rows.filter(row => row.outcome !== 'unattempted').length} / {sweep.total}</p>
              {Object.entries(SWEEP_LABELS).map(([outcome, label]) => (
                <div key={outcome} data-outcome={outcome}>{label}: {outcome === 'unattempted'
                  ? sweep.total - sweep.rows.filter(row => row.outcome !== 'unattempted').length
                  : sweep.rows.filter(row => row.outcome === outcome).length}</div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {data?.noQualifiedModel && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-800">
          <p className="text-sm font-black">لا يوجد نموذج مؤهل حالياً</p>
          <p className="mt-1 text-xs font-bold leading-relaxed">
            {data.noQualifiedModel.events[0]?.cause === 'NEVER_COMPUTED'
              ? 'ما في نموذج جاهز يشتغل هلأ، وما في ترتيب محفوظ أصلاً — أضف مزوداً ومفتاحاً من إعدادات الذكاء، وبعدين النظام بيبلّش يفحص.'
              : 'لا يوجد نموذج مؤهل حاليًا لهذه المهمة. يُحدّث النظام مزودًا بالتناوب كل ساعة. استئناف العمل يعتمد على نوع المهمة.'}
          </p>
          <p className="mt-1 text-[11px] font-bold leading-relaxed">
            المهام المتأثرة: {data.noQualifiedModel.purposes.map((purpose) => PURPOSE_LABELS[purpose] || purpose).join('، ')}
            {' · '}أول مرة صارت: {fmtDate(data.noQualifiedModel.firstSeenAt)}
            {' · '}آخر فحص: {fmtDate(data.noQualifiedModel.lastSeenAt)}
          </p>
          {data.noQualifiedModel.events.every((event) => event.choice === 'STAY_AUTO') && (
            <p className="mt-1 text-[11px] font-bold leading-relaxed">اخترت البقاء على التلقائي — النظام بيفحص كل ساعة لحتى يلاقي نموذج.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={acting || (sweep?.actorId === actorId && sweep?.state === 'running')} onClick={switchToManual} className="bg-[#0f2b46] text-[#f5f0e1] hover:bg-[#0f2b46]/90">بدّل لليدوي وكمّل شغلك</Button>
            <Button type="button" size="sm" variant="outline" disabled={acting || (sweep?.actorId === actorId && sweep?.state === 'running')} onClick={stayOnAuto}>خلّيك على التلقائي — بفحص بالخلفية</Button>
          </div>
        </div>
      )}

      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
          <div>
            <p className="text-sm font-black text-slate-900">
              الوضع الحالي: {data?.mode.auto ? 'تلقائي — النظام يختار المزود والنموذج لكل مهمة' : 'يدوي — ترتيبك اليدوي هو المعمول به'}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              نفس المفتاح الموجود في إعدادات النظام (AI_AUTO_MODE_ENABLED) — إطفاؤه يعيد ترتيبك اليدوي فوراً دون تغييره. الصوت/Live لا يخضع للاختيار التلقائي: {data?.voiceNote || 'الصوت بروتوكول أصلي — لا يُختار تلقائياً'}.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-600">{data?.mode.auto ? 'تلقائي' : 'يدوي'}</span>
            <Switch checked={!!data?.mode.auto} disabled={toggling || (sweep?.actorId === actorId && sweep?.state === 'running')} onCheckedChange={toggleAuto} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-2 py-4 text-xs font-bold text-slate-700 sm:grid-cols-2">
          <p>آخر تحديث لقوائم النماذج: {lastRefreshAt}{data?.lastRefresh?.lastProvider ? ` — آخر مزود: ${lastRefreshProvider}` : ''}</p>
          <p>آخر فحص للقدرات: {data?.lastCapabilityCheck ? fmtDate(data.lastCapabilityCheck.at) : 'لم يُسجَّل بعد — لم يعمل فحص قدرات حتى الآن'}</p>
          <p>المزود النشط حسب التشخيص: {data?.diagnostics?.activeProvider || '—'} — السياسة: {data?.diagnostics?.policy || '—'}</p>
          <p>{data?.diagnostics?.message || ''}</p>
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        {(data?.rankings || []).map((ranking) => (
          <Card key={ranking.purpose}>
            <CardContent className="space-y-2 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-black text-slate-900">{PURPOSE_LABELS[ranking.purpose] || ranking.purpose}</p>
                <span className="text-[10px] font-bold text-slate-400">{ranking.computedAt ? `حُسب في ${fmtDate(ranking.computedAt)}` : 'لم يُحسب بعد'}</span>
              </div>
              <p className="text-[11px] font-bold text-slate-500">
                {ranking.taskPreflightCurrent && ranking.taskPreflightAt
                  ? `آخر فحص للمهمة: ${fmtDate(ranking.taskPreflightAt)} — تُراعى نتيجة الفحص مع آخر نجاح فعلي للمهمة.`
                  : ranking.taskPreflightAt
                    ? `آخر فحص مهمة سابق: ${fmtDate(ranking.taskPreflightAt)} — انتهت صلاحيته، ويُجدَّد عندما تستدعي المهمة ذلك.`
                    : 'يظهر دليل كل نموذج لهذه المهمة عند توفره؛ الفحص العام ليس إثباتًا لقدرة المهمة.'}
              </p>
              {ranking.top ? (
                <p className="text-xs font-bold text-emerald-700">
                  أول نموذج مؤهل للطلب العادي وفق الدليل الحالي: {ranking.top.provider}:{ranking.top.model}
                  {typeof ranking.top.score === 'number' ? ` — النتيجة ${ranking.top.score}` : ''}
                </p>
              ) : (
                <p className="text-xs font-bold text-slate-500">
                  {!data?.mode.auto ? 'الوضع اليدوي مفعّل، لا يتم الاختيار من الترتيب التلقائي.' : ranking.retryAt ? `الخيارات متوقفة مؤقتًا. أقرب فرصة لإعادة التأهيل ${fmtDate(ranking.retryAt)}` : 'لا يوجد نموذج مؤهل لهذه المهمة حاليًا.'}
                </p>
              )}
              {ranking.lastSuccess && (
                <div className="rounded-lg bg-slate-50 p-2 text-xs leading-relaxed text-slate-700">
                  <strong>آخر نجاح تلقائي </strong>
                  <bdi dir="ltr">{ranking.lastSuccess.provider}:{ranking.lastSuccess.model}</bdi>
                  <span> · {fmtDate(ranking.lastSuccess.at)} · {ranking.lastSuccess.tier === 'free' ? 'مصنف مجانيًا وقت التنفيذ' : ranking.lastSuccess.tier === 'paid' ? 'مدفوع' : 'تكلفة غير معروفة'}</span>
                  <p>{ranking.lastSuccess.reason === 'fallback' ? 'نجح البديل بعد تعثر محاولة سابقة' : ranking.lastSuccess.reason === 'sticky' ? 'استمر مع نموذج نجح سابقًا' : 'نجح من المحاولة الأولى'} · عدد المحاولات {ranking.lastSuccess.attempts}</p>
                </div>
              )}
              <p className="text-[11px] text-slate-500">المتاحون للتجربة: {ranking.candidates.filter(c => c.eligible).length} من {ranking.candidates.length} نموذجًا في الجرد. نجحوا بفحص أو مهمة حديثة: {ranking.candidates.filter(c => c.qualified).length}. الباقي المتاح بدائل، وليسوا نتائج نجاح مؤكدة. الاختيار الفعلي يخضع أيضًا لميزانية الطلب وسياقه وسياسة المهام الحرجة.</p>
              {ranking.candidates.length === 0 ? (
                <p className="text-[11px] text-slate-400">لا توجد قائمة ترتيب محفوظة لهذه المهمة بعد.</p>
              ) : (
                <>
                  {[
                    { label: data?.mode.auto ? 'نماذج متاحة للتجربة الآن' : 'نماذج متاحة إذا شُغّل التلقائي', candidates: ranking.candidates.filter(c => c.eligible) },
                    { label: 'نماذج مستبعدة حاليًا', candidates: ranking.candidates.filter(c => !c.eligible) },
                  ].filter(group => group.candidates.length).map(group => (
                    <section key={group.label} className="space-y-1.5">
                      <p className="text-[11px] font-bold text-slate-700">{group.label} ({group.candidates.length})</p>
                      <ul className="max-h-96 space-y-1.5 overflow-y-auto">
                    {group.candidates.slice(0, expanded[ranking.purpose] ? undefined : 6).map((candidate) => (
                      <li key={`${candidate.provider}:${candidate.model}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                        <span className="text-[11px] font-bold text-slate-800" dir="ltr">{candidate.provider}:{candidate.model}</span>
                        <span className="flex flex-wrap items-center gap-1.5">
                          {readinessBadge(candidate.readiness)}
                          {costBadge(candidate)}
                          {typeof candidate.score === 'number' && <Badge className="bg-slate-100 text-slate-600">{candidate.score}</Badge>}
                          {candidate.excludedReason
                            ? candidate.excludedReason === candidate.readiness?.state ? null : <Badge className="bg-rose-50 text-rose-700">مستبعد: {exclusionLabels[candidate.excludedReason] || candidate.excludedReason}</Badge>
                            : <Badge className={candidate.qualified ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}>{candidate.qualified ? 'نجاح حديث لهذه المهمة' : candidate.eligible ? 'بديل متاح للتجربة' : 'مرشح في الجرد'}</Badge>}
                          {candidate.probe && <Badge className={candidate.probe.pass ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}>
                            {candidate.probe.pass ? `فحص سابق ناجح · ${candidate.probe.latencyMs}ms` : 'فحص سابق غير ناجح'}
                          </Badge>}
                        </span>
                        {candidate.readiness && (
                          <span className="w-full text-[11px] text-slate-600">
                            {candidate.readiness.state === 'READY' ? 'توقيت دليل المهمة' : candidate.readiness.source === 'task' ? 'نتيجة طلب فعلي' : 'فحص الجاهزية'} · {fmtDate(candidate.readiness.at)}
                            {candidate.readiness.reason ? ` · ${readinessReasonLabels[candidate.readiness.reason] || candidate.readiness.reason}` : ''}
                            {candidate.readiness.httpStatus ? ` · HTTP ${candidate.readiness.httpStatus}` : ''}
                            {candidate.readiness.state !== 'READY' && ` · إعادة المحاولة ممكنة بعد ${fmtDate(candidate.readiness.until)}`}
                          </span>
                        )}
                        {candidate.components && (
                          <span className="w-full text-[10px] font-bold text-slate-500">
                            جودة {candidate.components.quality} · نجاح مرجّح {candidate.components.recentSuccess} · التزام {candidate.components.adherence} · زمن {candidate.components.latency} · حصة {candidate.components.quota} · تكلفة {candidate.components.cost}
                          </span>
                        )}
                      </li>
                    ))}
                      </ul>
                    </section>
                  ))}
                  {(ranking.candidates.filter(c => c.eligible).length > 6 || ranking.candidates.filter(c => !c.eligible).length > 6) && (
                    <Button type="button" variant="outline" size="sm" onClick={() => setExpanded(prev => ({ ...prev, [ranking.purpose]: !prev[ranking.purpose] }))}>
                      {expanded[ranking.purpose] ? 'عرض أقل' : 'عرض جميع النماذج'}
                    </Button>
                  )}
                </>
              )}
              <p className="text-[10px] leading-relaxed text-slate-400">فحص الصحة العام لا يثبت صلاحية كل المهام. الأهلية تخص المهمة ومجموعة المفاتيح الحالية، لا كل مفتاح منفردًا. النماذج مجهولة التكلفة قابلة للتجربة وفق الإعدادات الحالية؛ المدفوع المعروف يخضع لإذن الدفع. التحقق هنا لا يحجز رصيدًا؛ الطلب الفعلي يراعي حدود التنفيذ.</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardContent className="space-y-2 py-4">
          <p className="text-sm font-black text-slate-900">الصحة والتبريد</p>
          {health.length === 0 && routerState.length === 0 ? (
            <p className="text-xs font-bold text-slate-500">لا توجد بيانات صحة أو تبريد مسجلة بعد — ستظهر هنا بعد أول فحص صحة أو أول محاولة راوتر.</p>
          ) : (
            <>
              {routerState.length > 0 && (
                <ul className="space-y-1">
                  {routerState.slice(0, 10).map((item, index) => (
                    <li key={index} className="text-[11px] font-bold text-slate-700">
                      {item.provider} — {item.type}{item.model ? ` — ${item.model}` : ''}{item.until ? ` — حتى ${fmtDate(item.until)}` : ''}{item.reason ? ` — ${item.reason}` : ''}
                    </li>
                  ))}
                </ul>
              )}
              {health.length > 0 && (
                <ul className="space-y-1">
                  {health.slice(0, 10).map((row) => (
                    <li key={`${row.provider}:${row.model}`} className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700">
                      <span dir="ltr">{row.provider}:{row.model}</span>
                      <Badge className={row.status === 'شغّال' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}>{row.status}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-2 py-4">
            <p className="text-sm font-black text-slate-900">سجل التبديلات (تلقائي ↔ يدوي)</p>
            {transitions.length === 0 ? (
              <p className="text-xs font-bold text-slate-500">لم يبدّل أحد الوضع بعد — أول تبديل سيظهر هنا.</p>
            ) : (
              <ul className="space-y-1">
                {transitions.map((entry, index) => (
                  <li key={index} className="text-[11px] font-bold text-slate-700">
                    {fmtDate(entry.at)} — من {entry.from === 'auto' ? 'تلقائي' : 'يدوي'} إلى {entry.to === 'auto' ? 'تلقائي' : 'يدوي'}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-2 py-4">
            <p className="text-sm font-black text-slate-900">سجل التحويل الاحتياطي (آخر 50)</p>
            {failovers.length === 0 ? (
              <p className="text-xs font-bold text-slate-500">لم يحدث تحويل احتياطي مسجل بعد — ستظهر هنا التشغيلات التي استخدمت نموذجاً بديلاً بعد فشل الأول.</p>
            ) : (
              <ul className="space-y-1">
                {failovers.slice(0, 10).map((row) => (
                  <li key={row.id} className="text-[11px] font-bold text-slate-700">
                    {fmtDate(row.createdAt)} — {row.stage} — {row.provider || '—'}:{row.model || '—'} — {row.success ? 'نجح بعد التحويل' : `فشل (${row.failureCategory || 'غير مصنف'})`}
                  </li>
                ))}
              </ul>
            )}
            {autoFailovers.length > 0 && (
              <div className="space-y-1 border-t border-slate-200 pt-2">
                <p className="text-xs font-black text-slate-800">محاولات التوجيه التلقائي الفاشلة (آخر {autoFailovers.length})</p>
                {autoFailovers.slice(0, 10).map((row) => (
                  <p key={row.id} className="text-[11px] font-bold text-slate-700" dir="auto">
                    {fmtDate(row.createdAt)} — {PURPOSE_LABELS[row.purpose || ''] || row.purpose || 'CHAT'} — {row.provider}:{row.model || '—'} — {row.failureKind}
                  </p>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
