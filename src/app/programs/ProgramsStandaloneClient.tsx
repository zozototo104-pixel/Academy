'use client'

import { useEffect, useState } from 'react'
import { useAppStore, type View } from '@/lib/store'
import { routeStateFromLocation } from '@/lib/app-routes'
import { Header, Footer, FloatingActions } from '@/components/aact/Shell'
import { ProgramsView } from '@/components/aact/ProgramsView'
import { ProgramDetailsView } from '@/components/aact/ProgramDetailsView'
import { ApplyView } from '@/components/aact/ApplyView'
import { VerifyView } from '@/components/aact/VerifyView'
import { AboutView } from '@/components/aact/AboutView'
import { ContactView } from '@/components/aact/ContactView'
import { DirectoryView } from '@/components/aact/DirectoryView'
import { AuthView } from '@/components/aact/AuthView'

// This route renders only the public programs family. Navigating from its
// shared Header to the dashboard/home/etc. must hand off to the actual Next
// route: updating Zustand + pushState alone leaves the wrong React tree mounted.
const supportedProgramViews: ReadonlySet<View> = new Set([
  'programs', 'program-detail', 'apply', 'verify', 'directory',
  'about', 'contact', 'auth',
])

export function ProgramsStandaloneClient() {
  const view = useAppStore((s) => s.view)
  const authTab = useAppStore((s) => s.authTab)
  const setUser = useAppStore((s) => s.setUser)
  const [routeReady, setRouteReady] = useState(false)
  const [sessionReady, setSessionReady] = useState(false)

  // This standalone public route does not mount the root page's /api/auth/me
  // initialization. Restore only the Header identity from the EXISTING
  // HttpOnly cookie; never prompt login or create a second login/session.
  useEffect(() => {
    let alive = true
    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => response.ok ? (await response.json()).user ?? null : null)
      .then((user) => { if (alive) setUser(user) })
      .catch((error) => {
        // Public programs remain accessible even during a network outage.
        console.warn('Failed to restore public programs header session.', error)
      })
      .finally(() => { if (alive) setSessionReady(true) })
    return () => { alive = false }
  }, [setUser])

  useEffect(() => {
    const syncRoute = () => {
      try {
        const route = routeStateFromLocation(window.location.pathname, window.location.search)
        if (route.view === 'home' && window.location.pathname.startsWith('/programs')) {
          useAppStore.setState({ view: 'programs', mobileMenuOpen: false })
        } else {
          useAppStore.setState({
            view: route.view,
            authTab: route.authTab || 'login',
            programsFilter: route.programsFilter || null,
            programDetailsId: route.programDetailsId || null,
            mobileMenuOpen: false,
          })
        }
      } catch {
        useAppStore.setState({ view: 'programs', programsFilter: null, programDetailsId: null, mobileMenuOpen: false })
      }
      setRouteReady(true)
    }
    syncRoute()
    window.addEventListener('popstate', syncRoute)
    return () => window.removeEventListener('popstate', syncRoute)
  }, [])

  useEffect(() => {
    if (!routeReady || supportedProgramViews.has(view)) return
    // navigate() already writes the correct URL with history.pushState, but
    // it cannot replace this standalone page's React tree. Reload the new
    // URL to mount the real home/student/admin route immediately.
    window.location.reload()
  }, [routeReady, view])

  const effectiveView = !routeReady && view === 'home' ? 'programs' : view

  return (
    <div className="flex min-h-screen flex-col bg-[#eef0f5]">
      {sessionReady && <Header />}
      <main className="flex-1">
        {!sessionReady ? (
          <div role="status" aria-live="polite" className="mx-auto flex min-h-[50vh] max-w-xl items-center justify-center px-4 text-center text-sm font-bold text-[#0f2b46]">
            جارٍ تجهيز صفحة البرامج والتحقق من الجلسة...
          </div>
        ) : (
          <>
            {effectiveView === 'programs' && <ProgramsView />}
            {effectiveView === 'program-detail' && <ProgramDetailsView />}
            {effectiveView === 'apply' && <ApplyView />}
            {effectiveView === 'verify' && <VerifyView />}
            {effectiveView === 'directory' && <DirectoryView />}
            {effectiveView === 'about' && <AboutView />}
            {effectiveView === 'contact' && <ContactView />}
            {effectiveView === 'auth' && <AuthView initialTab={authTab} />}
          </>
        )}
      </main>
      {effectiveView !== 'auth' && <Footer />}
      <FloatingActions />
    </div>
  )
}
