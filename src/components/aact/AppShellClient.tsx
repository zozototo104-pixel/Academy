'use client'

import { api, clearToken, useAppStore } from '@/lib/store'
import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { AcademyLogo, Header, Footer, FloatingActions } from '@/components/aact/Shell'
import { HomeView } from '@/components/aact/HomeView'
import { Loader2 } from 'lucide-react'
import { unlockAudioOnFirstGesture } from '@/lib/audioPlayer'
import { routeStateFromLocation } from '@/lib/app-routes'
import { peekPendingMeetingInvite, pendingMeetingInvitePath } from '@/lib/pending-meeting-invite'

const Office = dynamic(() => import('@/components/campus/Office'), { ssr:false })

function LazyViewLoader() {
  return (
    <div className="flex h-[60vh] items-center justify-center bg-[#eef0f5]">
      <div className="rounded-[2rem] border border-[#1d2947]/10 bg-white px-7 py-6 text-center shadow-xl">
        <AcademyLogo size={64} className="mx-auto mb-3" />
        <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#bf1646]" />
        <p className="mt-3 text-[11px] font-black tracking-[0.22em] text-[#1d2947]/55">LOADING MODULE</p>
      </div>
    </div>
  )
}

const STARTUP_SEEN_KEY = 'aact_startup_seen_v2'

function hasSeenStartup(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return localStorage.getItem(STARTUP_SEEN_KEY) === '1' || sessionStorage.getItem('aact_skip_startup') === '1'
  } catch {
    return false
  }
}

function markStartupSeen() {
  try {
    localStorage.setItem(STARTUP_SEEN_KEY, '1')
    sessionStorage.setItem('aact_skip_startup', '1')
  } catch (error) {
    console.warn('Failed to persist academy startup seen flags.', error)
  }
}

function AcademyStartupScreen({ label = 'SYSTEM INITIALIZATION', onDone, durationMs = 1180 }: { label?: string; onDone?: () => void; durationMs?: number }) {
  const [progress, setProgress] = useState(1)
  const [exiting, setExiting] = useState(false)
  const onDoneRef = useRef(onDone)
  const doneRef = useRef(false)

  useEffect(() => {
    onDoneRef.current = onDone
  }, [onDone])

  const finish = () => {
    if (doneRef.current) return
    doneRef.current = true
    setProgress(100)
    markStartupSeen()
    setExiting(true)
    window.setTimeout(() => onDoneRef.current?.(), 430)
  }

  useEffect(() => {
    const start = performance.now()
    const total = Math.max(720, durationMs)
    const t = window.setInterval(() => {
      const elapsed = performance.now() - start
      const next = Math.min(100, Math.max(1, Math.floor((elapsed / total) * 100)))
      setProgress(next)
      if (next >= 100) {
        window.clearInterval(t)
        finish()
      }
    }, 16)
    return () => window.clearInterval(t)
  }, [durationMs])

  return (
    <div className={`aact-startup-screen ${exiting ? 'is-exiting' : ''} fixed inset-0 z-[9999] flex min-h-screen max-w-[100vw] items-center justify-center overflow-hidden px-4 text-white sm:px-8`}>
      <div className="w-full max-w-xl text-center">
        <div className="aact-startup-logo mx-auto mb-12 flex h-48 w-48 items-center justify-center rounded-full sm:h-56 sm:w-56">
          <img
            src="/aact-logo.png"
            alt="شعار الأكاديمية"
            width={250}
            height={250}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            className="h-[250px] w-[250px] object-contain drop-shadow-[0_24px_45px_rgba(0,0,0,0.35)]"
          />
        </div>
        <div className="aact-startup-count flex items-end justify-center gap-3 font-black leading-none" dir="ltr">
          <span className="text-[7rem] tracking-tight sm:text-[9rem]">{String(progress).padStart(2, '0')}</span>
          <span className="mb-5 text-4xl text-[#8d1b32] sm:mb-7 sm:text-5xl">%</span>
        </div>
        <p className="mt-7 text-[11px] font-black uppercase tracking-[0.72em] text-white/42 sm:text-xs">AMERICAN ACADEMY</p>
        <p className="mt-4 text-[10px] font-black uppercase tracking-[0.48em] text-[#bf1646]/90">{label}</p>
        <div className="aact-startup-progress-line mx-auto mt-12 h-[5px] w-full max-w-md overflow-hidden rounded-full bg-white/18" dir="ltr" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} role="progressbar">
          <div className="aact-startup-progress-fill h-full w-full rounded-full bg-white transition-transform duration-75 ease-linear" style={{ transform: `scaleX(${progress / 100})` }} />
        </div>
      </div>
      <div className="aact-startup-vertical-progress hidden sm:block" aria-hidden="true">
        <span style={{ height: `${progress}%` }} />
      </div>
    </div>
  )
}

const ProgramsView = dynamic(() => import('@/components/aact/ProgramsView').then((m) => m.ProgramsView), { ssr: false, loading: LazyViewLoader })
const ProgramDetailsView = dynamic(() => import('@/components/aact/ProgramDetailsView').then((m) => m.ProgramDetailsView), { ssr: false, loading: LazyViewLoader })
const ApplyView = dynamic(() => import('@/components/aact/ApplyView').then((m) => m.ApplyView), { ssr: false, loading: LazyViewLoader })
const AuthView = dynamic(() => import('@/components/aact/AuthView').then((m) => m.AuthView), { ssr: false, loading: LazyViewLoader })
const VerifyView = dynamic(() => import('@/components/aact/VerifyView').then((m) => m.VerifyView), { ssr: false, loading: LazyViewLoader })
const VisitorMeetings = dynamic(() => import('@/components/aact/VisitorMeetings').then((m) => m.VisitorMeetings), { ssr: false, loading: LazyViewLoader })
const DirectoryView = dynamic(() => import('@/components/aact/DirectoryView').then((m) => m.DirectoryView), { ssr: false, loading: LazyViewLoader })
const AboutView = dynamic(() => import('@/components/aact/AboutView').then((m) => m.AboutView), { ssr: false, loading: LazyViewLoader })
const ContactView = dynamic(() => import('@/components/aact/ContactView').then((m) => m.ContactView), { ssr: false, loading: LazyViewLoader })
const DashboardView = dynamic(() => import('@/components/aact/DashboardView').then((m) => m.DashboardView), { ssr: false, loading: LazyViewLoader })
const UnitView = dynamic(() => import('@/components/aact/UnitView').then((m) => m.UnitView), { ssr: false, loading: LazyViewLoader })
const ExamView = dynamic(() => import('@/components/aact/ExamView').then((m) => m.ExamView), { ssr: false, loading: LazyViewLoader })
const AIChatView = dynamic(() => import('@/components/aact/AIChatView').then((m) => m.AIChatView), { ssr: false, loading: LazyViewLoader })
const AgentView = dynamic(() => import('@/components/aact/AgentView').then((m) => m.AgentView), { ssr: false, loading: LazyViewLoader })
const AdminView = dynamic(() => import('@/components/aact/AdminView').then((m) => m.AdminView), { ssr: false, loading: LazyViewLoader })
const SupervisorView = dynamic(() => import('@/components/aact/SupervisorView').then((m) => m.SupervisorView), { ssr: false, loading: LazyViewLoader })
const AdminStudentPreview = dynamic(() => import('@/components/aact/AdminStudentPreview').then((m) => m.AdminStudentPreview), { ssr: false, loading: LazyViewLoader })
const AdminAgentPreview = dynamic(() => import('@/components/aact/AdminAgentPreview').then((m) => m.AdminAgentPreview), { ssr: false, loading: LazyViewLoader })

function PWARegister() {
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
  }, [])
  return null
}

export default function AppShellClient({ initialView }: { initialView: import('@/lib/store').View }) {
  const {
    view,
    authTab,
    user,
    setUser,
    authChecked,
    setAuthChecked,
    programDetailsId,
    activeProgramId,
    activeUnitId,
    activeExamId,
    programsFilter,
    studentPreviewId,
    agentPreviewId,
    navigate,
  } = useAppStore()
  const didAutoRouteRef = useRef(false)
  const [authRecovering, setAuthRecovering] = useState(false)
  // Keep the first client render identical to the server HTML.
  // Startup state is presentation-only; authentication now relies on the HttpOnly cookie.
  const [startupDone, setStartupDone] = useState(initialView !== 'home')

  useEffect(() => {
    try {
      if (hasSeenStartup()) {
        setStartupDone(true)
      }
    } catch (error) {
      console.warn('Failed to inspect startup route state.', error)
    }
  }, [])

  // Load current user on mount
  useEffect(() => {
    let alive = true
    const q = new URLSearchParams(window.location.search)
    const resetSession = q.get('reset_session') === '1' || q.get('email_verified') === '1'
    if (resetSession) {
      clearToken()
      setUser(null)
    }
    if (q.has('authToken')) {
      q.delete('authToken')
      const cleanUrl = `${window.location.pathname}${q.toString() ? `?${q.toString()}` : ''}${window.location.hash}`
      window.history.replaceState(null, '', cleanUrl)
    }
    const routeState = routeStateFromLocation(window.location.pathname, window.location.search)
    const currentView = routeState.view || view
    const oauthReturn = q.get('oauth') || ''
    const protectedViews = ['dashboard', 'unit', 'exam', 'chat', 'admin', 'supervisor', 'student-preview', 'agent-preview']
    const routeForUser = (u: any) => u?.role === 'ADMIN' ? 'admin' : u?.role === 'SUPERVISOR' ? 'supervisor' : u?.role === 'VISITOR' ? 'visitor' : 'dashboard'
    const loadMe = async () => {
      const maxAttempts = oauthReturn ? 6 : 1

      let last: any = null
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const res = await fetch('/api/auth/me', {
          cache: 'no-store',
          credentials: 'same-origin',
        })
        const data = await res.json().catch(() => ({}))
        last = data
        if (res.ok && data?.user) return data
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 180 + attempt * 160))
        }
      }
      return last || { user: null }
    }
    loadMe()
      .then((d) => {
        if (!alive) return
        setAuthRecovering(false)
        if (d?.user) {
          setUser(d.user)
          const targetView = routeForUser(d.user)
          if (currentView === 'auth' || oauthReturn) {
            // ضيف اجتماع بجلسة قائمة ودعوة معلّقة في متصفحه: إلى
            // اجتماعه مباشرة بدل لوحته.
            const pendingInvite = peekPendingMeetingInvite()
            if (pendingInvite) {
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- صفحة الدعوة مسار Next مستقل خارج هذا التطبيق الأحادي
              window.location.assign(pendingMeetingInvitePath(pendingInvite))
              return
            }
            navigate(targetView as any)
          }
        } else {
          clearToken()
          setUser(null)
          setAuthRecovering(false)
          if (protectedViews.includes(currentView)) navigate('auth')
        }
      })
      .catch(() => {
        if (!alive) return
        // عند رجوع Safari/Chrome من كاميرا الفيديو أو ضعف الشبكة قد يفشل فحص الجلسة لحظياً.
        // لا نرمي المستخدم للرئيسية إذا كان يفتح صفحة محمية، بل نعرض شاشة إعادة اتصال.
        clearToken()
        setAuthRecovering(false)
        setUser(null)
        if (protectedViews.includes(currentView)) navigate('auth')
      })
      .finally(() => { if (alive) setAuthChecked(true) })

    // فتح قناة الصوت عالمياً بأول لمسة — يضمن عمل النطق (TTS) على iOS Safari
    unlockAudioOnFirstGesture()

    // دعم فتح الصفحات مباشرة برابط حقيقي مثل /admin مع استمرار دعم /?view=admin القديم.
    const directRoute = routeStateFromLocation(window.location.pathname, window.location.search)
    useAppStore.setState({
      view: directRoute.view,
      authTab: directRoute.authTab || 'login',
      applyTab: directRoute.applyTab || 'apply',
      mobileMenuOpen: false,
      programsFilter: directRoute.programsFilter || null,
      programDetailsId: directRoute.programDetailsId || null,
      activeProgramId: directRoute.activeProgramId || null,
      activeUnitId: directRoute.activeUnitId || null,
      activeExamId: directRoute.activeExamId || null,
      activeExamKind: directRoute.activeExamKind || 'unit',
      studentPreviewId: directRoute.studentPreviewId || null,
      agentPreviewId: directRoute.agentPreviewId || null,
    })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const applyBrowserRoute = () => {
      try {
        const next = routeStateFromLocation(window.location.pathname, window.location.search)
        useAppStore.setState({
          view: next.view,
          authTab: next.authTab || 'login',
          applyTab: next.applyTab || 'apply',
          ...(next.view === 'apply' && next.applyTab === 'track' ? { applyProgramTitle: null, applyProgramId: null } : {}),
          mobileMenuOpen: false,
          programsFilter: next.programsFilter || null,
          programDetailsId: next.programDetailsId || null,
          activeProgramId: next.activeProgramId || null,
          activeUnitId: next.activeUnitId || null,
          activeExamId: next.activeExamId || null,
          activeExamKind: next.activeExamKind || 'unit',
          studentPreviewId: next.studentPreviewId || null,
          agentPreviewId: next.agentPreviewId || null,
        })
      } catch (error) {
        console.warn('Failed to apply browser route state after popstate.', error)
      }
    }
    window.addEventListener('popstate', applyBrowserRoute)
    return () => window.removeEventListener('popstate', applyBrowserRoute)
  }, [])

  useEffect(() => {
    if (!authChecked || didAutoRouteRef.current) return
    // بعد شاشة البداية يبقى الزائر في الصفحة الرئيسية كما في الموقع الرسمي.
    // توجيه الطالب/الإدارة يتم فقط بعد تسجيل الدخول أو عند فتح رابط مباشر فيه ?view=...
    didAutoRouteRef.current = true
  }, [authChecked])

  const studentOnlyViews = ['dashboard', 'unit', 'exam']
  const protectedViews = ['dashboard', 'unit', 'exam', 'chat', 'admin', 'supervisor', 'student-preview', 'agent-preview', 'visitor']
  const needsAuthRecovery = authChecked && authRecovering && protectedViews.includes(view)
  const effectiveView = needsAuthRecovery
    ? view
    : authChecked && view === 'visitor' && user?.role !== 'VISITOR' && user?.role !== 'ADMIN'
        ? 'home'
    : authChecked && user?.role !== 'STUDENT' && studentOnlyViews.includes(view)
      ? (user?.role === 'ADMIN' ? 'admin' : user?.role === 'SUPERVISOR' ? 'supervisor' : user?.role === 'VISITOR' ? 'visitor' : 'home')
      : authChecked && view === 'supervisor' && user?.role !== 'SUPERVISOR'
        ? 'home'
      : authChecked && (view === 'student-preview' || view === 'agent-preview') && user?.role !== 'ADMIN'
        ? 'home'
        : view

  const retryAuthCheck = async () => {
    setAuthRecovering(false)
    setAuthChecked(false)
    try {
      const res = await fetch('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
      })
      const d = await res.json().catch(() => ({ user: null }))
      if (res.ok && d?.user) {
        setUser(d.user)
        navigate(d.user.role === 'ADMIN' ? 'admin' : d.user.role === 'SUPERVISOR' ? 'supervisor' : d.user.role === 'VISITOR' ? 'visitor' : 'dashboard')
      } else {
        clearToken()
        setUser(null)
        navigate('auth')
      }
    } catch {
      clearToken()
      setUser(null)
      navigate('auth')
    } finally {
      setAuthChecked(true)
    }
  }

  useEffect(() => {
    if (!authChecked) return
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    })
  }, [authChecked, effectiveView, programDetailsId, activeProgramId, activeUnitId, activeExamId, programsFilter, studentPreviewId, agentPreviewId])

  const [officeActivity,officeAt]=useState('')
  useEffect(()=>{
    function location(e:Event){officeAt((e as CustomEvent<string>).detail)}
    window.addEventListener('campus-location',location)
    return ()=>window.removeEventListener('campus-location',location)
  },[])
  const showChrome = startupDone && authChecked && !needsAuthRecovery && effectiveView !== 'auth'

  return (
    <div className="flex min-h-screen flex-col bg-[#eef0f5]">
      <PWARegister />
      {showChrome && <Header />}
      {showChrome && user && ['STUDENT','ADMIN','SUPERVISOR','VISITOR'].includes(user.role) && <Office key={user.id} view={['dashboard','supervisor'].includes(effectiveView)&&officeActivity||effectiveView} hide={effectiveView==='exam'||user.role==='VISITOR'} />}
      <main className="flex-1">
        {!startupDone ? (
          <>
            <HomeView />
            <AcademyStartupScreen onDone={() => setStartupDone(true)} />
          </>
        ) : !authChecked ? (
          <LazyViewLoader />
        ) : needsAuthRecovery ? (
          <div className="mx-auto flex min-h-[60vh] max-w-xl items-center justify-center px-4">
            <div className="rounded-3xl border border-amber-200 bg-white p-6 text-center shadow-lg">
              <Loader2 className="mx-auto mb-3 h-9 w-9 animate-spin text-[#c9a227]" />
              <h1 className="text-lg font-black text-[#0f2b46]">جاري استعادة الجلسة</h1>
              <p className="mt-2 text-sm font-bold leading-7 text-slate-600">
                حدث انقطاع مؤقت أثناء فتح صفحة محمية مثل قاعة المناقشة أو بوابة الطالب. لن يتم تحويلك للرئيسية تلقائياً؛ أعد المحاولة أو انتظر ثواني حتى يعود الاتصال.
              </p>
              <button onClick={retryAuthCheck} className="mt-5 rounded-xl bg-[#0f2b46] px-5 py-3 text-sm font-black text-[#f5f0e1] shadow hover:bg-[#12365c]">
                إعادة الاتصال بالجلسة
              </button>
            </div>
          </div>
        ) : (
          <>
            {effectiveView === 'home' && <HomeView />}
            {effectiveView === 'programs' && <ProgramsView />}
            {effectiveView === 'program-detail' && <ProgramDetailsView />}
            {effectiveView === 'apply' && <ApplyView />}
            {effectiveView === 'auth' && <AuthView initialTab={authTab} />}
            {effectiveView === 'dashboard' && <DashboardView />}
            {effectiveView === 'unit' && <UnitView />}
            {effectiveView === 'exam' && <ExamView />}
            {effectiveView === 'chat' && <AIChatView />}
            {effectiveView === 'agent' && <AgentView key={user?.id || 'guest'} />}
            {effectiveView === 'admin' && <AdminView />}
            {effectiveView === 'supervisor' && <SupervisorView />}
            {effectiveView === 'student-preview' && <AdminStudentPreview />}
            {effectiveView === 'agent-preview' && <AdminAgentPreview />}
            {effectiveView === 'verify' && <VerifyView />}
            {effectiveView === 'visitor' && <VisitorMeetings />}
            {effectiveView === 'directory' && <DirectoryView />}
            {effectiveView === 'about' && <AboutView />}
            {effectiveView === 'contact' && <ContactView />}
          </>
        )}
      </main>
      {showChrome && effectiveView !== 'chat' && <Footer />}
      {showChrome && <FloatingActions />}
    </div>
  )
}
