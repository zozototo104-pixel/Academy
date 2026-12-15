'use client'

import { useAppStore, api } from '@/lib/store'
import { getServiceFlow } from '@/lib/service-flows'
import { useEffect, useState } from 'react'
import { toast, useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion'
import { Input } from '@/components/ui/input'
import { Search, ChevronLeft, Users2, Loader2 } from 'lucide-react'
import {
  GraduationCap, Award, Briefcase, ShieldCheck, Building2, BookOpen,
  Clock3, BadgeCheck, CheckCircle2, ClipboardList, FileCheck2, PackageCheck, MessagesSquare,
  Presentation, Headphones, Megaphone, Calendar, HardHat, HeartPulse, Calculator, Monitor,
  Compass, Library, Newspaper, Plane, ShoppingCart, Gauge, Users, Sparkles,
  TrendingUp, Network, School, Clipboard, Languages, Globe, FileText, Star,
} from 'lucide-react'

const ICONS: Record<string, any> = {
  briefcase: Briefcase, award: Award, 'book-open': BookOpen,
  'shield-check': ShieldCheck, 'building-2': Building2, 'graduation-cap': GraduationCap,
  'file-check-2': FileCheck2, 'package-check': PackageCheck, 'messages-square': MessagesSquare,
  presentation: Presentation, headphones: Headphones, megaphone: Megaphone, calendar: Calendar,
  'hard-hat': HardHat, 'heart-pulse': HeartPulse, calculator: Calculator, monitor: Monitor,
  compass: Compass, library: Library, newspaper: Newspaper, plane: Plane, 'shopping-cart': ShoppingCart,
  gauge: Gauge, users: Users, 'badge-check': BadgeCheck, sparkles: Sparkles,
  'trending-up': TrendingUp, network: Network, school: School, clipboard: Clipboard,
  languages: Languages, globe: Globe, 'file-text': FileText, star: Star, bot: Sparkles,
}

const CATEGORY_LABEL: Record<string, string> = {
  DIPLOMA: 'دبلوم مهني',
  DOCTORATE: 'دكتوراه مهنية',
  MASTERS: 'ماجستير مهني',
  ACCREDITATION: 'اعتماد دولي',
  INTL_CERT: 'شهادة دولية',
  SERVICE: 'خدمة مهنية',
}

const FILTERS: { key: string; label: string }[] = [
  { key: 'ALL', label: 'الكل' },
  { key: 'MASTERS', label: 'الماجستير' },
  { key: 'DOCTORATE', label: 'الدكتوراه' },
  { key: 'DEGREES', label: 'ماجستير ودكتوراة' },
  { key: 'INTL_CERT', label: 'الشهادات الدولية' },
  { key: 'DIPLOMA', label: 'الدبلومات التدريبية' },
  { key: 'ACCREDITATION', label: 'الاعتمادات' },
  { key: 'SERVICE', label: 'الخدمات المهنية' },
]

export function matchFilter(p: { category: string }, f: string): boolean {
  if (f === 'ALL') return true
  if (f === 'DEGREES') return p.category === 'MASTERS' || p.category === 'DOCTORATE'
  return p.category === f
}

interface Program {
  id: string
  slug: string
  titleAr: string
  titleEn?: string
  description: string
  category: string
  hours?: number | null
  price?: number | null
  icon: string
  features: string[]
  unitsCount: number
  deferredStudy?: boolean
  researchIntakeOpen?: boolean | null
  enrolled: boolean
}

interface InvoiceLite {
  invoiceNo: string
  description: string
  amount: number
  currency: string
}

export function ProgramsView() {
  const { user, navigate, openProgram, openProgramDetails, openApply, programsFilter } = useAppStore()
  const [programs, setPrograms] = useState<Program[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState(programsFilter || 'ALL')
  const [search, setSearch] = useState('')
  const { toast } = useToast()

  const load = async () => {
    let hadCache = false
    try {
      const cachedVersion = localStorage.getItem('aact_programs_summary_version')
      const cached = cachedVersion ? JSON.parse(localStorage.getItem(`aact_programs_summary_${cachedVersion}`) || '[]') : []
      if (Array.isArray(cached) && cached.length > 0) {
        hadCache = true
        setPrograms(cached)
        setLoading(false)
      }
    } catch (error) {
      console.warn('Failed to read cached programs summary.', error)
    }

    try {
      const d = user
        ? await api<{ programs: Program[]; catalogVersion?: string | null }>('/api/programs?summary=1')
        : await fetch('/api/programs?summary=1&public=1', { headers: { Accept: 'application/json' } }).then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            return res.json() as Promise<{ programs: Program[]; catalogVersion?: string | null }>
          })
      const list = Array.isArray(d.programs) ? d.programs : []
      setPrograms(list)
      if (list.length > 0) {
        try {
          const version = d.catalogVersion || 'current'
          localStorage.setItem('aact_program_count', String(list.length))
          localStorage.setItem('aact_programs_summary_version', version)
          localStorage.setItem(`aact_programs_summary_${version}`, JSON.stringify(list.slice(0, 140)))
        } catch (error) {
          console.warn('Failed to cache programs summary.', error)
        }
      }
    } catch (error) {
      console.warn('Failed to load programs list.', error)
      if (!hadCache) toast({ title: 'خطأ', description: 'تعذر تحميل البرامج', variant: 'destructive' })
    } finally {
      if (!hadCache) setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  useEffect(() => {
    setFilter(programsFilter || 'ALL')
    setSearch('')
  }, [programsFilter])

  // الالتحاق بالبرنامج يتم عبر إجراءات الالتحاق الرسمية (دليل الإجراءات):
  // بيانات كاملة → رفع الوثائق → الإقرار → سداد رسوم التقديم 30$ → دراسة الإدارة → بعد القبول سداد الرسوم كاملة
  const startAdmission = (p: Program) => {
    if (p.researchIntakeOpen === false) return
    if (p.enrolled) {
      openProgram(p.id)
      return
    }
    if (!user) {
      toast({ title: 'تنبيه', description: 'أنشئ حسابك أو سجل دخولك أولاً ثم قدّم طلب الالتحاق' })
      navigate('auth')
      return
    }
    openApply(p.titleAr, p.id)
  }

  const searchWords = search.trim().split(/\s+/).filter(Boolean)
  const matchesSearch = (p: Program) => {
    if (!searchWords.length) return true
    const hay = `${p.titleAr} ${p.titleEn || ''}`
    return searchWords.every((w) => hay.includes(w))
  }

  const filtered = programs
    .filter((p) => matchFilter(p, filter))
    .filter(matchesSearch)

  return (
    <div className="aact-fade-in mx-auto max-w-7xl px-4 py-10">
      <h1 className="text-2xl font-black text-[#0f2b46] sm:text-3xl">الخدمات والبرامج المهنية</h1>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-600">
        جميع المسارات صادرة عن الأكاديمية الأمريكية للاستشارات والتدريب: الدرجات المهنية، الدبلومات، الشهادات الدولية، الاعتمادات، الحقائب، معادلة الخبرة، والاستشارات المؤسسية.
      </p>

      {/* Filters + search */}
      <div className="mt-6 flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded-full px-4 py-2 text-xs font-extrabold transition-colors sm:text-sm ${
                filter === f.key
                  ? 'bg-[#0f2b46] text-[#e0b83a]'
                  : 'border border-[#0f2b46]/15 bg-white text-[#0f2b46] hover:bg-[#0f2b46]/5'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            placeholder="ابحث عن برنامج... (موارد بشرية، مشاريع...)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-white pr-10"
          />
        </div>
      </div>

      {loading ? (
        <div className="mt-8 grid gap-5 lg:grid-cols-2">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-64 animate-pulse rounded-2xl bg-slate-100" />
          ))}
        </div>
      ) : (
        <div className="mt-8 grid gap-6 lg:grid-cols-2">
          {filtered.map((p) => {
            const Icon = ICONS[p.icon] || GraduationCap
            const flow = getServiceFlow(p.slug)
            const serviceLike = flow ? !flow.isStudyProgram : p.category === 'SERVICE'
            const displayDescription = p.description || flow?.summary || ''
            const displayFeatures = p.features?.length ? p.features : (flow?.highlights || [])
            const researchIntakeClosed = p.researchIntakeOpen === false
            const displayAction = researchIntakeClosed ? 'التقديم مغلق حتى اعتماد الإدارة' : flow?.cardAction || (serviceLike ? 'اطلب الخدمة الآن' : 'قدّم طلب الالتحاق بالبرنامج')
            return (
              <Card key={p.id} className="aact-card flex flex-col border-[#0f2b46]/10 bg-white">
                <CardContent className="flex flex-1 flex-col p-6">
                  <div className="mb-4 flex items-start gap-4">
                    <div className="rounded-xl bg-[#0f2b46] p-3 text-[#e0b83a]">
                      <Icon className="h-7 w-7" />
                    </div>
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">
                          {flow?.kicker || CATEGORY_LABEL[p.category]}
                        </Badge>
                        {p.enrolled && (
                          <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">
                            <CheckCircle2 className="ml-1 h-3 w-3" /> مسجل
                          </Badge>
                        )}
                      </div>
                      <h2 className="mt-2 text-lg font-black leading-snug text-[#0f2b46]">{p.titleAr}</h2>
                      {p.titleEn && <p className="text-xs font-bold text-[#a8841a]">{p.titleEn}</p>}
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-slate-600">{displayDescription}</p>
                  {p.deferredStudy&&!p.enrolled&&<p className="rounded-lg bg-amber-50 p-2 text-xs font-bold leading-6 text-amber-900">تسجيل مؤجل — بدء الدراسة مع الدفعة المعتمدة</p>}

                  <div className="mt-4 flex flex-wrap gap-2 text-xs font-bold">
                    {p.hours && (
                      <span className="flex items-center gap-1 rounded-full bg-[#0f2b46]/5 px-3 py-1.5 text-[#0f2b46]">
                        <Clock3 className="h-3.5 w-3.5" /> {p.hours} ساعة
                      </span>
                    )}
                    {p.price != null && (
                      <span className="flex items-center gap-1 rounded-full bg-[#c9a227]/15 px-3 py-1.5 text-[#a8841a]">
                        <BadgeCheck className="h-3.5 w-3.5" /> {p.price}$
                      </span>
                    )}
                    <span className="flex items-center gap-1 rounded-full bg-[#0f2b46]/5 px-3 py-1.5 text-[#0f2b46]">
                      <Users2 className="h-3.5 w-3.5" /> {flow?.metrics?.[0] ? `${flow.metrics[0].value} — ${flow.metrics[0].label}` : p.unitsCount > 0 ? `${p.unitsCount} وحدات` : serviceLike ? 'خدمة مهنية' : p.deferredStudy ? 'محتوى وفق خطة الدفعة' : 'برنامج اعتماد'}
                    </span>
                  </div>

                  {displayFeatures.length > 0 && (
                    <Accordion type="single" collapsible className="mt-4">
                      <AccordionItem value="features" className="border-slate-100">
                        <AccordionTrigger className="py-2.5 text-xs font-extrabold text-[#0f2b46] hover:no-underline">
                          {serviceLike ? 'مكونات الخدمة' : 'مميزات البرنامج'} ({displayFeatures.length})
                        </AccordionTrigger>
                        <AccordionContent>
                          <ul className="space-y-2 pb-1">
                            {displayFeatures.map((f, i) => (
                              <li key={i} className="flex items-start gap-2 text-xs leading-relaxed text-slate-600">
                                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                {f}
                              </li>
                            ))}
                          </ul>
                        </AccordionContent>
                      </AccordionItem>
                    </Accordion>
                  )}

                  <div className="mt-auto space-y-2 pt-4">
                    <Button
                      variant="outline"
                      onClick={() => openProgramDetails(p.id)}
                      className="w-full border-[#0f2b46]/20 font-extrabold text-[#0f2b46] hover:bg-[#0f2b46]/5"
                    >
                      {serviceLike ? 'تفاصيل هذه الخدمة' : 'تفاصيل هذا البرنامج'}
                      <ChevronLeft className="mr-1 h-4 w-4" />
                    </Button>
                    <Button
                      disabled={researchIntakeClosed && !p.enrolled}
                      onClick={() => startAdmission(p)}
                      className={`w-full font-extrabold ${
                        p.enrolled
                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                          : 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]'
                      }`}
                    >
                      {p.enrolled ? (
                        <>ادرس البرنامج <ChevronLeft className="mr-1 h-4 w-4" /></>
                      ) : (
                        <>
                          <ClipboardList className="ml-2 h-4 w-4" />
                          {displayAction}
                        </>
                      )}
                    </Button>
                    {researchIntakeClosed && !p.enrolled && (
                      <p className="mt-2 text-center text-[11px] font-black leading-relaxed text-amber-700">تقديم طلبات اعتماد الباحث الأكاديمي مغلق حالياً حتى اعتماد الإدارة للإعدادات وفتح التقديم.</p>
                    )}
                    {!p.enrolled && !researchIntakeClosed && (
                      <p className="mt-2 text-center text-[10px] font-bold leading-relaxed text-slate-400">
                        {flow?.steps?.slice(0, 4).join(' ← ') || (serviceLike ? 'بيانات الطلب ← إرفاق ما يلزم ← دراسة الإدارة ← تحديد التسعير أو الموعد ← إشعار المتقدم' : 'بيانات كاملة ← رفع الوثائق ← الإقرار ← رسوم تقديم 30$ ← دراسة الإدارة ← بعد القبول سداد الرسوم الدراسية')}
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
          {filtered.length === 0 && (
            <div className="col-span-full rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
              <Search className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="text-sm font-bold text-slate-500">لا توجد برامج مطابقة لبحثك — جرّب كلمة أخرى أو اختر تصنيفاً مختلفاً</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
