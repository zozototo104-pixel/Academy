'use client'

import { useAppStore, api, clearToken } from '@/lib/store'
import { peekPendingMeetingInvite, pendingMeetingInvitePath } from '@/lib/pending-meeting-invite'
import { peekPendingReturnView, clearPendingReturnView } from '@/lib/pending-return-view'
import { AcademyLogo } from '@/components/aact/Shell'
import { useEffect, useState, type FormEvent } from 'react'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  ArrowRight, Bot, GraduationCap, Loader2, LockKeyhole, LogIn, Mail,
  MapPin, Phone, ShieldCheck, Sparkles, UserRound, UserPlus,
} from 'lucide-react'

export function AuthView({ initialTab = 'login' }: { initialTab?: 'login' | 'register' }) {
  const { setUser, navigate } = useAppStore()
  const { toast } = useToast()
  const [loading, setLoading] = useState<'login' | 'register' | 'google' | null>(null)

  const [loginData, setLoginData] = useState({ email: '', password: '' })
  const [regData, setRegData] = useState({ name: '', email: '', password: '', phone: '', country: '', website: '' })

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const error = params.get('oauth_error')
    if (error) {
      const message = error === 'google_not_configured'
        ? 'يجب إضافة GOOGLE_CLIENT_ID و GOOGLE_CLIENT_SECRET في Vercel لتفعيل الدخول عبر Google.'
        : 'تعذر تسجيل الدخول عبر Google. جرّب مرة أخرى أو استخدم البريد وكلمة المرور.'
      toast({ title: 'Google Login', description: message, variant: 'destructive' })
    }
    if (params.get('reset_session') === '1' || params.get('email_verified') === '1') {
      clearToken()
      setUser(null)
    }
    if (params.get('email_verified') === '1') {
      const email = params.get('email') || ''
      setLoginData((prev) => ({ ...prev, email: email || prev.email }))
      toast({ title: 'تم تأكيد البريد', description: 'يمكنك الآن تسجيل الدخول بالبريد المؤكد، وتم إغلاق أي جلسة قديمة في هذا المتصفح.' })
    }
    const verifyError = params.get('verify_email')
    if (verifyError) {
      toast({ title: 'تعذر تأكيد البريد', description: 'رابط تأكيد البريد غير صالح أو انتهت صلاحيته. جرّب تسجيل الدخول لإرسال رابط جديد.', variant: 'destructive' })
    }
  }, [toast])

  const doGoogleLogin = () => {
    setLoading('google')
    window.location.href = '/api/auth/google'
  }

  const doLogin = async (e?: FormEvent) => {
    e?.preventDefault()
    setLoading('login')
    const pendingInvite = peekPendingMeetingInvite()
    try {
      const d = await api<{ user: any; trainerPortalDefault?: boolean }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ ...loginData, ...(pendingInvite ? { inviteToken: pendingInvite } : {}) }),
      })
      try { sessionStorage.setItem('aact_skip_startup', '1') } catch (error) { console.warn('Failed to persist startup skip flag after login.', error) }
      setUser(d.user)
      toast({ title: `أهلاً بعودتك ${d.user.name}!`, description: 'تم تسجيل الدخول بنجاح' })
      // ضيف اجتماع جاء من رابط دعوة: يُعاد إلى اجتماعه مباشرة بدل
      // لوحته (صفحة الدعوة تستلم تأكيده تلقائيًا هناك).
      if (pendingInvite) {
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- صفحة الدعوة مسار Next مستقل خارج هذا التطبيق الأحادي
        window.location.assign(pendingMeetingInvitePath(pendingInvite))
        return
      }
      // عودة إلى نموذج بانتظار الإكمال (وكالة/التحاق): يعود المستخدم إلى
      // نموذجه بدل لوحته — بلا مؤشر يبقى الدخول العادي إلى اللوحة كما هو.
      const pendingReturn = peekPendingReturnView()
      if (pendingReturn) {
        clearPendingReturnView()
        navigate(pendingReturn)
        return
      }
      if (d.trainerPortalDefault) {
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- private trainer route is outside the app shell
        window.location.assign('/trainer')
        return
      }
      navigate(d.user.role === 'ADMIN' ? 'admin' : d.user.role === 'SUPERVISOR' ? 'supervisor' : d.user.role === 'VISITOR' ? 'visitor' : 'dashboard')
    } catch (err: any) {
      toast({ title: 'خطأ في الدخول', description: err.message, variant: 'destructive' })
    } finally {
      setLoading(null)
    }
  }

  const doRegister = async (e?: FormEvent) => {
    e?.preventDefault()
    setLoading('register')
    clearToken()
    setUser(null)
    try {
      const d = await api<{ user: any; requiresEmailVerification?: boolean; verificationEmailSent?: boolean; message?: string }>('/api/auth/register', {
        method: 'POST',
        headers: { 'X-AACT-Register-Form': 'web' },
        body: JSON.stringify(regData),
      })
      if (!d.requiresEmailVerification && d.user) {
        try { sessionStorage.setItem('aact_skip_startup', '1') } catch (error) { console.warn('Failed to persist startup skip flag after registration.', error) }
        setUser(d.user)
        // مسجّل جديد جاء من نموذج بانتظار الإكمال: يعود إلى نموذجه بدل لوحته.
        const pendingReturn = peekPendingReturnView()
        if (pendingReturn) {
          clearPendingReturnView()
          navigate(pendingReturn)
          return
        }
        navigate('dashboard')
        return
      }
      setLoginData((prev) => ({ ...prev, email: d.user?.email || regData.email }))
      setRegData((prev) => ({ ...prev, password: '' }))
      toast({
        title: 'تحقق من بريدك الإلكتروني',
        description: d.message || (d.verificationEmailSent ? 'أرسلنا لك رابط تأكيد البريد. بعد التأكيد يمكنك تسجيل الدخول.' : 'تم إنشاء الحساب، لكن تعذر إرسال رابط التأكيد حالياً.'),
      })
    } catch (err: any) {
      toast({ title: 'خطأ في التسجيل', description: err.message, variant: 'destructive' })
    } finally {
      setLoading(null)
    }
  }

  const features = [
    { icon: GraduationCap, t: 'بوابة طالب احترافية', d: 'برامجك، وحداتك، اختباراتك، شهاداتك في مكان واحد' },
    { icon: Bot, t: 'مشرف ذكي صوت وكتابة', d: 'مساعد تعليمي يرافق الطالب ويشرح ويصحح' },
    { icon: ShieldCheck, t: 'تحقق واعتماد رقمي', d: 'شهادات وأكواد تحقق ومسار متابعة واضح' },
  ]

  return (
    <div className="aact-auth-screen aact-fade-in relative min-h-screen overflow-hidden px-4 py-10 text-[#f8f8fb] sm:py-14">
      <div className="pointer-events-none absolute inset-0 opacity-25" aria-hidden="true">
        <div className="absolute -right-24 top-12 h-72 w-72 rounded-full bg-[#bf1646] blur-3xl" />
        <div className="absolute -left-24 bottom-8 h-80 w-80 rounded-full bg-[#b08a38] blur-3xl" />
      </div>

      <div className="relative mx-auto grid w-full min-w-0 max-w-6xl grid-cols-1 items-center gap-8 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
        <section className="min-w-0 text-center lg:text-right">
          <button
            onClick={() => navigate('home')}
            className="mb-7 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-4 py-2 text-xs font-black text-white/85 backdrop-blur transition hover:bg-white/10"
          >
            <ArrowRight className="h-4 w-4" />
            العودة للرئيسية
          </button>
          <div className="mx-auto mb-7 flex h-32 w-32 items-center justify-center rounded-full border border-[#b08a38]/45 bg-white/5 shadow-2xl backdrop-blur lg:mx-0">
            <AcademyLogo size={112} light />
          </div>
          <p className="mb-3 text-[11px] font-black uppercase tracking-[0.45em] text-[#b08a38]">American Academy</p>
          <h1 className="min-w-0 max-w-full break-words text-2xl font-black leading-[1.35] text-white sm:text-5xl">
            بوابة الدخول إلى
            <span className="block text-[#ff9bb6]">الأكاديمية الأمريكية</span>
          </h1>
          <p className="mt-5 max-w-xl text-sm font-bold leading-8 text-white/70 lg:max-w-none">
            نظام دخول موحد للطالب والمشرف والإدارة، مصمم بنفس هوية الموقع الجديد مع تجربة واضحة وسريعة على الجوال.
          </p>
          <div className="mt-7 grid gap-3">
            {features.map((f) => {
              const Icon = f.icon
              return (
                <div key={f.t} className="flex items-start gap-3 rounded-3xl border border-white/10 bg-white/[0.06] p-4 text-right backdrop-blur">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-[#b08a38]/40 bg-[#273452] text-[#b08a38]">
                    <Icon className="h-6 w-6" />
                  </span>
                  <span className="min-w-0 break-words">
                    <strong className="block text-sm font-black text-white">{f.t}</strong>
                    <span className="mt-1 block text-xs font-bold leading-6 text-white/55">{f.d}</span>
                  </span>
                </div>
              )
            })}
          </div>
        </section>

        <section className="min-w-0 rounded-[2rem] border border-white/12 bg-white/[0.08] p-3 shadow-2xl backdrop-blur-xl sm:p-5">
          <div className="min-w-0 rounded-[1.5rem] bg-white p-3 min-[360px]:p-5 text-[#1d2947] shadow-2xl sm:p-7">
            <div className="mb-6 text-center">
              <span className="mb-3 inline-flex rounded-full bg-[#f5e7cd] px-4 py-1.5 text-[11px] font-black text-[#8b6c2c]">
                <Sparkles className="ml-1 h-3.5 w-3.5" />
                نظام الدخول الأكاديمي
              </span>
              <h2 className="text-2xl font-black">حسابك في الأكاديمية</h2>
              <p className="mt-2 text-xs font-bold leading-6 text-slate-500">سجّل الدخول أو أنشئ حساباً جديداً للالتحاق والمتابعة</p>
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={!!loading}
              onClick={doGoogleLogin}
              className="mb-4 min-h-[52px] h-auto w-full min-w-0 whitespace-normal px-2 py-2 rounded-[1.35rem] border border-[#d9c38a]/45 bg-gradient-to-l from-white via-[#fffdf8] to-[#f7f2e6] text-sm font-black text-[#1d2947] shadow-[0_14px_32px_rgba(29,41,71,0.12)] transition hover:-translate-y-0.5 hover:border-[#b08a38] hover:bg-[#fffaf0] hover:text-[#10213b] disabled:opacity-70"
            >
              {loading === 'google' ? (
                <Loader2 className="ml-2 h-5 w-5 animate-spin text-[#b08a38]" />
              ) : (
                <span className="ml-2 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-white text-lg font-black shadow-sm">
                  <span className="text-[#4285f4]">G</span>
                </span>
              )}
              المتابعة باستخدام Google
            </Button>
            <div className="mb-4 flex items-center gap-3 text-[11px] font-bold text-slate-400">
              <span className="h-px flex-1 bg-gradient-to-l from-transparent via-slate-200 to-slate-200" />
              أو استخدم البريد الإلكتروني
              <span className="h-px flex-1 bg-gradient-to-r from-transparent via-slate-200 to-slate-200" />
            </div>

            <Tabs key={initialTab} defaultValue={initialTab} dir="rtl">
              <TabsList className="grid h-auto min-h-12 w-full min-w-0 grid-cols-2 rounded-2xl bg-[#edf0f7] p-1">
                <TabsTrigger value="login" className="min-w-0 whitespace-normal rounded-xl px-1 text-xs font-black sm:text-sm data-[state=active]:bg-[#1d2947] data-[state=active]:text-white">تسجيل الدخول</TabsTrigger>
                <TabsTrigger value="register" className="min-w-0 whitespace-normal rounded-xl px-1 text-xs font-black sm:text-sm data-[state=active]:bg-[#bf1646] data-[state=active]:text-white">حساب جديد</TabsTrigger>
              </TabsList>

              <TabsContent value="login">
                <form onSubmit={doLogin} className="mt-5 space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="login-email" className="font-black text-[#1d2947]"><Mail className="ml-1 inline h-4 w-4 text-[#bf1646]" /> البريد الإلكتروني</Label>
                    <Input
                      id="login-email" type="email" required dir="ltr" placeholder="you@example.com"
                      className="h-12 rounded-2xl border-slate-200 bg-slate-50 text-left font-bold focus-visible:ring-[#bf1646]"
                      value={loginData.email}
                      onChange={(e) => setLoginData({ ...loginData, email: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="login-pass" className="font-black text-[#1d2947]"><LockKeyhole className="ml-1 inline h-4 w-4 text-[#bf1646]" /> كلمة المرور</Label>
                    <Input
                      id="login-pass" type="password" required dir="ltr" placeholder="••••••••"
                      className="h-12 rounded-2xl border-slate-200 bg-slate-50 text-left font-bold focus-visible:ring-[#bf1646]"
                      value={loginData.password}
                      onChange={(e) => setLoginData({ ...loginData, password: e.target.value })}
                    />
                  </div>
                  <button type="button" onClick={() => { window.location.href = '/forgot-password' }} className="block text-xs font-black text-[#bf1646] hover:underline">
                    نسيت كلمة السر؟
                  </button>
                  <Button type="submit" disabled={!!loading} className="h-auto min-h-12 w-full min-w-0 whitespace-normal px-2 py-2 rounded-2xl bg-[#bf1646] text-base font-black text-white shadow-lg shadow-[#bf1646]/25 hover:bg-[#a61139]">
                    {loading === 'login' ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <LogIn className="ml-2 h-5 w-5" />}
                    دخول إلى المنصة
                  </Button>
                  <p className="text-center text-[11px] font-bold leading-6 text-slate-400">
                    دخول الإدارة والمشرف والطالب من نفس البوابة، والصلاحيات تظهر تلقائياً بعد الدخول.
                  </p>
                </form>
              </TabsContent>

              <TabsContent value="register">
                <form onSubmit={doRegister} className="mt-6 space-y-4">
                  <div className="hidden" aria-hidden="true">
                    <Label htmlFor="reg-website">الموقع الإلكتروني</Label>
                    <Input
                      id="reg-website"
                      name="website"
                      tabIndex={-1}
                      autoComplete="off"
                      value={regData.website}
                      onChange={(e) => setRegData({ ...regData, website: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="reg-name" className="font-black text-[#1d2947]"><UserRound className="ml-1 inline h-4 w-4 text-[#bf1646]" /> الاسم الكامل *</Label>
                    <Input id="reg-name" required placeholder="مثال: أحمد محمد" className="h-12 rounded-2xl border-slate-200 bg-slate-50 font-bold focus-visible:ring-[#bf1646]"
                      value={regData.name} onChange={(e) => setRegData({ ...regData, name: e.target.value })} />
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="reg-email" className="font-black text-[#1d2947]"><Mail className="ml-1 inline h-4 w-4 text-[#bf1646]" /> البريد الإلكتروني *</Label>
                      <Input id="reg-email" type="email" required dir="ltr" className="h-12 rounded-2xl border-slate-200 bg-slate-50 text-left font-bold focus-visible:ring-[#bf1646]" placeholder="you@example.com"
                        value={regData.email} onChange={(e) => setRegData({ ...regData, email: e.target.value })} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="reg-pass" className="font-black text-[#1d2947]"><LockKeyhole className="ml-1 inline h-4 w-4 text-[#bf1646]" /> كلمة المرور *</Label>
                      <Input id="reg-pass" type="password" required minLength={6} dir="ltr" className="h-12 rounded-2xl border-slate-200 bg-slate-50 text-left font-bold focus-visible:ring-[#bf1646]" placeholder="6 أحرف على الأقل"
                        value={regData.password} onChange={(e) => setRegData({ ...regData, password: e.target.value })} />
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="reg-phone" className="font-black text-[#1d2947]"><Phone className="ml-1 inline h-4 w-4 text-[#bf1646]" /> رقم الهاتف / واتساب</Label>
                      <Input id="reg-phone" dir="ltr" className="h-12 rounded-2xl border-slate-200 bg-slate-50 text-left font-bold focus-visible:ring-[#bf1646]" placeholder="+9665xxxxxxxx"
                        value={regData.phone} onChange={(e) => setRegData({ ...regData, phone: e.target.value })} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="reg-country" className="font-black text-[#1d2947]"><MapPin className="ml-1 inline h-4 w-4 text-[#bf1646]" /> الدولة</Label>
                      <Input id="reg-country" className="h-12 rounded-2xl border-slate-200 bg-slate-50 font-bold focus-visible:ring-[#bf1646]" placeholder="مثال: مصر"
                        value={regData.country} onChange={(e) => setRegData({ ...regData, country: e.target.value })} />
                    </div>
                  </div>
                  <Button type="submit" disabled={!!loading} className="h-auto min-h-12 w-full min-w-0 whitespace-normal px-2 py-2 rounded-2xl bg-[#1d2947] text-base font-black text-white shadow-lg shadow-[#1d2947]/20 hover:bg-[#26375e]">
                    {loading === 'register' ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <UserPlus className="ml-2 h-5 w-5" />}
                    إنشاء الحساب والانضمام
                  </Button>
                </form>
              </TabsContent>
            </Tabs>
          </div>
        </section>
      </div>
    </div>
  )
}
