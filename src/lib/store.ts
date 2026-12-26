'use client'

import { create } from 'zustand'
import { pathForView } from './app-routes'
import { adoptGuestAgentDraft, clearAgentDraft, clearAgentStagedDocs } from './agent-draft'
import { adoptGuestAgentFiles, clearPendingAgentFiles } from './agent-pending-files'
import { peekPendingReturnView } from './pending-return-view'

export type View =
  | 'home'
  | 'programs'
  | 'program-detail'
  | 'apply'
  | 'auth'
  | 'dashboard'
  | 'unit'
  | 'exam'
  | 'chat'
  | 'agent'
  | 'admin'
  | 'supervisor'
  | 'student-preview'
  | 'agent-preview'
  | 'verify'
  | 'visitor'
  | 'directory'
  | 'about'
  | 'contact'

function scrollPageToTopSoon() {
  if (typeof window === 'undefined') return
  const run = () => {
    try {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    } catch (error) {
      console.warn('Failed to scroll application page to top.', error)
    }
  }
  run()
  window.requestAnimationFrame(run)
  window.setTimeout(run, 80)
}

function updateBrowserRoute(view: View, params: Record<string, string | null | undefined> = {}) {
  if (typeof window === 'undefined') return
  try {
    const next = pathForView(view, params)
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (next !== current) window.history.pushState({ aact: true }, '', next)
  } catch (error) {
    console.warn('Failed to update browser route for application navigation.', error)
  }
  scrollPageToTopSoon()
}

export interface AppUser {
  id: string
  name: string
  email: string
  role: string
  country?: string | null
}

interface AppState {
  user: AppUser | null
  authChecked: boolean
  view: View
  authTab: 'login' | 'register'
  applyTab: 'apply' | 'track'
  setApplyTab: (tab: 'apply' | 'track') => void
  activeProgramId: string | null
  programDetailsId: string | null
  programsFilter: string | null
  activeUnitId: string | null
  activeExamId: string | null
  activeExamKind: 'unit' | 'final'
  studentPreviewId: string | null
  agentPreviewId: string | null
  applyProgramTitle: string | null // برنامج محدد مسبقاً لنموذج طلب الالتحاق
  applyProgramId: string | null // المعرّف الحقيقي للبرنامج لمنع الالتباس بين العناوين المتشابهة
  mobileMenuOpen: boolean
  setUser: (u: AppUser | null) => void
  setAuthChecked: (v: boolean) => void
  navigate: (view: View, params?: Record<string, string | null | undefined>) => void
  goBack: (fallbackView?: View, params?: Record<string, string | null | undefined>) => void
  openPrograms: (filter?: string) => void
  openProgram: (id: string, section?: 'schedule') => void
  openProgramDetails: (id: string) => void
  openUnit: (id: string) => void
  openExam: (id: string, kind?: 'unit' | 'final') => void
  openStudentPreview: (studentId: string) => void
  openAgentPreview: (agentId: string) => void
  openApply: (programTitle?: string, programId?: string) => void
  setMobileMenuOpen: (v: boolean) => void
}

export const useAppStore = create<AppState>((set, get) => ({
  user: null,
  authChecked: false,
  view: 'home',
  authTab: 'login',
  applyTab: 'apply',
  setApplyTab: (tab) => {
    if (get().view === 'apply' && get().applyTab !== tab) updateBrowserRoute('apply', { tab })
    set({ applyTab: tab })
  },
  activeProgramId: null,
  programDetailsId: null,
  programsFilter: null,
  activeUnitId: null,
  activeExamId: null,
  activeExamKind: 'unit',
  studentPreviewId: null,
  agentPreviewId: null,
  mobileMenuOpen: false,
  applyProgramTitle: null,
  applyProgramId: null,
  setUser: (u) => {
    const previousId = get().user?.id || null
    const nextId = u?.id || null
    if (previousId !== nextId) {
      if (previousId) {
        clearAgentDraft(previousId)
        clearAgentStagedDocs(previousId)
        clearPendingAgentFiles(previousId)
      }
      if (nextId) {
        if (!previousId && peekPendingReturnView() === 'agent') {
          adoptGuestAgentDraft(nextId)
          adoptGuestAgentFiles(nextId)
        } else {
          clearAgentDraft()
          clearAgentStagedDocs()
          clearPendingAgentFiles()
        }
      } else if (previousId) {
        clearAgentDraft()
        clearAgentStagedDocs()
        clearPendingAgentFiles()
      }
    }
    set({ user: u })
  },
  setAuthChecked: (v) => set({ authChecked: v }),
  navigate: (view, params = {}) => {
    updateBrowserRoute(view, params)
    set({
      view,
      authTab: view === 'auth' && params.tab === 'register' ? 'register' : 'login',
      applyTab: view === 'apply' && params.tab === 'track' ? 'track' : 'apply',
      ...(view === 'apply' && params.tab === 'track' ? { applyProgramTitle: null, applyProgramId: null } : {}),
      mobileMenuOpen: false,
      programsFilter: null,
      ...(view !== 'program-detail' ? { programDetailsId: null } : {}),
      ...(view !== 'student-preview' ? { studentPreviewId: null } : {}),
      ...(view !== 'agent-preview' ? { agentPreviewId: null } : {}),
    })
  },
  goBack: (fallbackView = 'home', params = {}) => {
    if (typeof window !== 'undefined' && window.history.state && window.history.state.aact === true) {
      window.history.back()
      return
    }
    updateBrowserRoute(fallbackView, params)
    set({
      view: fallbackView,
      authTab: fallbackView === 'auth' && params.tab === 'register' ? 'register' : 'login',
      applyTab: fallbackView === 'apply' && params.tab === 'track' ? 'track' : 'apply',
      mobileMenuOpen: false,
      activeProgramId: params.programId || null,
      activeUnitId: params.unitId || null,
      activeExamId: params.examId || null,
      activeExamKind: params.kind === 'final' ? 'final' : 'unit',
      programDetailsId: params.program || null,
      programsFilter: params.filter || null,
    })
  },
  openPrograms: (filter) => {
    updateBrowserRoute('programs', filter ? { filter } : {})
    set({
      view: 'programs',
      programsFilter: filter || null,
      programDetailsId: null,
      activeProgramId: null,
      activeUnitId: null,
      activeExamId: null,
      mobileMenuOpen: false,
    })
  },
  openProgram: (id, section) => {
    updateBrowserRoute('dashboard', { programId: id, section })
    set({ activeProgramId: id, view: 'dashboard', mobileMenuOpen: false })
  },
  openProgramDetails: (id) => {
    updateBrowserRoute('program-detail', { program: id })
    set({
      programDetailsId: id,
      view: 'program-detail',
      programsFilter: null,
      activeProgramId: null,
      activeUnitId: null,
      activeExamId: null,
      mobileMenuOpen: false,
    })
  },
  openUnit: (id) => {
    updateBrowserRoute('unit', { unitId: id })
    set({ activeUnitId: id, view: 'unit' })
  },
  openExam: (id, kind = 'unit') => {
    updateBrowserRoute('exam', { examId: id, kind })
    set({ activeExamId: id, activeExamKind: kind, view: 'exam' })
  },
  openStudentPreview: (studentId) => {
    updateBrowserRoute('student-preview', { studentId })
    set({
      studentPreviewId: studentId,
      view: 'student-preview',
      mobileMenuOpen: false,
      programsFilter: null,
      programDetailsId: null,
      activeProgramId: null,
      activeUnitId: null,
      activeExamId: null,
    })
  },
  openAgentPreview: (agentId) => {
    updateBrowserRoute('agent-preview', { agentId })
    set({
      agentPreviewId: agentId,
      view: 'agent-preview',
      mobileMenuOpen: false,
      programsFilter: null,
      programDetailsId: null,
      activeProgramId: null,
      activeUnitId: null,
      activeExamId: null,
    })
  },
  openApply: (programTitle, programId) => {
    updateBrowserRoute('apply')
    set({
      applyTab: 'apply',
      applyProgramTitle: programTitle || null,
      applyProgramId: programId || null,
      view: 'apply',
      mobileMenuOpen: false,
    })
  },
  setMobileMenuOpen: (v) => set({ mobileMenuOpen: v }),
}))

// جلسة المتصفح أصبحت cookie-only عبر HttpOnly cookie.
// هذه الصادرات تبقى مؤقتاً لتقليل كسر الاستيرادات القديمة دون قراءة أو كتابة أي Bearer token في تخزين المتصفح.
export function getToken(): string | null {
  return null
}

export function saveToken(_t: string) {
  // Intentionally no-op: browser auth uses the HttpOnly session cookie only.
}

export function clearToken() {
  // Intentionally no-op: server-side logout/session expiry owns cookie cleanup.
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isTransientFetchError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase()
  return (
    msg.includes('load failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('fetch failed') ||
    msg.includes('temporarily unavailable')
  )
}

export type ApiError = Error & { data?: any; status?: number; code?: string }

// retry:false لحسم لا يجوز تكراره تلقائياً (قرار يُصالح بقراءة
// السجل بعد فقد الرد): محاولة حقيقية واحدة بنفس مسار المصادقة
// ومعالجة الأخطاء، بلا إعادة mutation صامتة.
export async function api<T = any>(url: string, options?: RequestInit & { retry?: boolean; clearUserOnUnauthorized?: boolean }): Promise<T> {
  const { retry, clearUserOnUnauthorized = true, ...requestInit } = options ?? {}
  const isForm = typeof FormData !== 'undefined' && requestInit.body instanceof FormData
  const maxAttempts = isForm || retry === false ? 1 : 3
  let lastNetworkError: unknown = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        ...requestInit,
        cache: 'no-store',
        headers: {
          ...(isForm ? {} : { 'Content-Type': 'application/json' }),
          ...(requestInit.headers || {}),
        },
      })
      const data = await res.json().catch(() => ({}))
      // انتهت صلاحية الجلسة على الخادم → نظّف المستخدم المحلي (وإلا تبقى الواجهة تعتبره مسجلاً)
      if (res.status === 401 && clearUserOnUnauthorized) {
        try { useAppStore.setState({ user: null }) } catch (error) { console.warn('Failed to clear app user after unauthorized API response.', error) }
      }
      if (!res.ok) {
        const fallbackMessage = res.status === 403
          ? 'رفض الخادم الطلب 403. أعد تسجيل الدخول كإدارة، ثم جرّب مرة أخرى.'
          : `HTTP ${res.status}`
        const err = new Error(data?.error || fallbackMessage) as ApiError
        err.data = data
        err.status = res.status
        err.code = data?.code ? String(data.code) : undefined
        throw err
      }
      return data as T
    } catch (err) {
      if (!isTransientFetchError(err) || attempt >= maxAttempts) {
        throw err
      }
      lastNetworkError = err
      await wait(450 * attempt)
    }
  }

  throw lastNetworkError || new Error('تعذر الاتصال بالخادم')
}
