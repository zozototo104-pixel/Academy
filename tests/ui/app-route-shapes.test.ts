import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AuthView } from '../../src/components/aact/AuthView'
import { matchFilter } from '../../src/components/aact/ProgramsView'
import { isKnownAppPath, pathForView, routeStateFromLocation, VALID_APP_VIEWS } from '../../src/lib/app-routes'
import { useAppStore } from '../../src/lib/store'

test('all generated application links keep a registered route shape', () => {
  for (const view of VALID_APP_VIEWS) {
    const link = pathForView(view, { programId: 'p1', unitId: 'u1', examId: 'e1', studentId: 's1', agentId: 'a1' })
    expect(isKnownAppPath(new URL(link, 'https://local.invalid').pathname)).toBe(true)
  }
})

test('unknown paths, extra segments and invalid encodings are rejected', () => {
  for (const path of ['/missing-page', '/about/missing', '/programs/p1/extra', '/admin/students/s1/extra', '/unit', '/exam', '/%ZZ', '/unit/a%2Fb', '/register/extra', '/services/extra', '/verify/unknown', '/verify/certificates/token/extra']) {
    expect(isKnownAppPath(path)).toBe(false)
  }
})

test('register opens the new-account form while login keeps the login form', () => {
  for (const [path, tab, label, field, absentField] of [
    ['/register', 'register', 'حساب جديد', 'reg-name', 'login-email'],
    ['/login', 'login', 'تسجيل الدخول', 'login-email', 'reg-name'],
  ] as const) {
    expect(isKnownAppPath(path)).toBe(true)
    const route = routeStateFromLocation(path, '')
    expect(route).toEqual({ view: 'auth', authTab: tab })
    const html = renderToStaticMarkup(createElement(AuthView, { initialTab: route.authTab }))
    expect(html).toMatch(new RegExp(`<button[^>]*aria-selected="true"[^>]*>${label}</button>`))
    expect(html).toContain(`id="${field}"`)
    expect(html).not.toContain(`id="${absentField}"`)
  }
})

test('services selects only SERVICE programs, including when stale query filters exist', () => {
  const programs = [
    { id: 'service', category: 'SERVICE' },
    { id: 'diploma', category: 'DIPLOMA' },
    { id: 'masters', category: 'MASTERS' },
  ]
  expect(isKnownAppPath('/services')).toBe(true)
  for (const search of ['', '?filter=DIPLOMA', '?view=programs&filter=DIPLOMA']) {
    const route = routeStateFromLocation('/services', search)
    expect(route.view).toBe('programs')
    expect(programs.filter((program) => matchFilter(program, route.programsFilter || 'ALL')).map((program) => program.id)).toEqual(['service'])
  }
})

test('the certificate verification entry without a token retains the home page', () => {
  expect(isKnownAppPath('/verify/certificates')).toBe(true)
  expect(routeStateFromLocation('/verify/certificates', '')).toEqual({ view: 'home' })
  expect(routeStateFromLocation('/verify', '')).toEqual({ view: 'verify' })
  expect(routeStateFromLocation('/certificates', '')).toEqual({ view: 'verify' })
})

test('application tracking survives direct and legacy URLs without leaking into ordinary application navigation', () => {
  expect(pathForView('apply', { tab: 'track' })).toBe('/apply?tab=track')
  expect(routeStateFromLocation('/apply', '?tab=track')).toEqual({ view: 'apply', applyTab: 'track' })
  expect(routeStateFromLocation('/', '?view=apply&tab=track').applyTab).toBe('track')
  expect(routeStateFromLocation('/apply', '?tab=unknown').applyTab).toBeUndefined()
  const previous = useAppStore.getState()
  try {
    useAppStore.getState().openApply('Synthetic program', 'fixture-program')
    expect(useAppStore.getState().applyProgramId).toBe('fixture-program')
    useAppStore.getState().navigate('apply', { tab: 'track' })
    expect(useAppStore.getState().applyTab).toBe('track')
    expect(useAppStore.getState().applyProgramId).toBeNull()
    useAppStore.getState().setApplyTab('apply')
    expect(useAppStore.getState().applyTab).toBe('apply')
    useAppStore.getState().navigate('apply', { tab: 'track' })
    useAppStore.getState().openApply('Other program', 'other-fixture')
    expect(useAppStore.getState().applyTab).toBe('apply')
    expect(useAppStore.getState().applyProgramId).toBe('other-fixture')
  } finally {
    useAppStore.setState(previous)
  }
})

test('ordinary auth navigation resets a previous register tab', () => {
  const previous = useAppStore.getState()
  try {
    useAppStore.getState().navigate('auth', { tab: 'register' })
    expect(useAppStore.getState().authTab).toBe('register')
    expect(pathForView('auth', { tab: 'register' })).toBe('/register')
    useAppStore.getState().navigate('auth')
    expect(useAppStore.getState().authTab).toBe('login')
    expect(pathForView('auth')).toBe('/login')
  } finally {
    useAppStore.setState(previous)
  }
})
