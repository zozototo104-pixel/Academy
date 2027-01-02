import { afterEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import CampusAdmin from '../../src/components/campus/CampusAdmin'
import { canOpenService, counterTarget, serviceSource } from '../../src/components/campus/CampusService'

const ADMIN_CAMPUS_SECTIONS = [
  ['now', 'المقر الآن'],
  ['study', 'قاعة المذاكرة'],
  ['requests', 'طلبات المراجعة'],
  ['staff', 'الموظفون والمكاتب'],
  ['announcements', 'الإعلانات والأسئلة'],
  ['voice', 'الصوت الحي'],
  ['library', 'المكتبة والكتب'],
  ['prices', 'الأسعار والاشتراكات'],
  ['graduation', 'الخريجون السابقون'],
] as const

const originalWindow = (globalThis as Record<string, unknown>).window

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window
  } else {
    ;(globalThis as Record<string, unknown>).window = originalWindow
  }
})

function withLocationSearch(search: string) {
  ;(globalThis as Record<string, unknown>).window = {
    location: { search },
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

describe('Exact official section routing for Admin Campus (9 sections) and Supervisor Desk', () => {
  test('RED->GREEN: direct /admin?tab=campus&section=<sec> opens the exact requested section when CampusAdmin is mounted without initialSection prop', () => {
    for (const [sec, label] of ADMIN_CAMPUS_SECTIONS) {
      withLocationSearch(`?tab=campus&section=${sec}`)
      const html = renderToStaticMarkup(createElement(CampusAdmin))
      expect(html, `region aria-label for section=${sec}`).toContain(`aria-label="${label}"`)
      expect(html, `active button for section=${sec}`).toMatch(
        new RegExp(`aria-pressed="true"[^>]*>${label}</button>`),
      )
      if (sec !== 'now') {
        expect(html, `section=${sec} must NOT show "المقر الآن" as active`).not.toMatch(
          /aria-pressed="true"[^>]*>المقر الآن<\/button>/,
        )
      }
    }

    // Invalid or missing section falls back safely to "المقر الآن" (now)
    withLocationSearch('?tab=campus&section=invalid-section')
    const fallbackHtml = renderToStaticMarkup(createElement(CampusAdmin))
    expect(fallbackHtml).toContain('aria-label="المقر الآن"')
    expect(fallbackHtml).toMatch(/aria-pressed="true"[^>]*>المقر الآن<\/button>/)
  })

  test('initialSection prop (used by /campus/counter/admin?section=<sec>) opens all 9 authorized sections accurately', () => {
    for (const [sec, label] of ADMIN_CAMPUS_SECTIONS) {
      const html = renderToStaticMarkup(<CampusAdmin initialSection={sec} />)
      expect(html, `counter section=${sec}`).toContain(`aria-label="${label}"`)
      expect(html, `counter active button=${sec}`).toMatch(
        new RegExp(`aria-pressed="true"[^>]*>${label}</button>`),
      )
    }
  })

  test('CampusService maps all 9 admin campus sections and official supervisor sections without dropping section query', () => {
    for (const [sec] of ADMIN_CAMPUS_SECTIONS) {
      const href = `/admin?tab=campus&section=${sec}`
      expect(canOpenService(href), href).toBe(true)
      expect(counterTarget(href), href).toEqual({ title: 'إدارة المقر', src: `/campus/counter/admin?section=${sec}` })
      expect(serviceSource(href), href).toBe(`/campus/counter/admin?section=${sec}`)
    }
    expect(serviceSource('/admin?tab=campus')).toBe('/campus/counter/admin')

    for (const sec of ['students', 'lectures', 'review'] as const) {
      const href = `/supervisor?section=${sec}`
      expect(canOpenService(href), href).toBe(true)
      expect(counterTarget(href), href).toEqual({ title: 'مكتب الإشراف', src: `/campus/counter/supervisor?section=${sec}` })
      expect(serviceSource(href), href).toBe(`/campus/counter/supervisor?section=${sec}`)
    }
    expect(serviceSource('/supervisor')).toBe('/campus/counter/supervisor')

    // Disallowed/unknown sections must be rejected at allowlist boundary
    for (const bad of ['/admin?tab=campus&section=evil', '/supervisor?section=evil', '/admin?tab=campus&section=study&extra=1']) {
      expect(canOpenService(bad), bad).toBe(false)
      expect(serviceSource(bad), bad).toBeNull()
    }
  })

  test('RED->GREEN: /campus/counter/supervisor passes initialSection, SupervisorView initializes & syncs from URL section, and AdminView preserves campus section on aact-admin-tab', () => {
    const counterSrc = readFileSync(join(import.meta.dir, '../../src/app/campus/counter/[desk]/page.tsx'), 'utf8')
    const supervisorSrc = readFileSync(join(import.meta.dir, '../../src/components/aact/SupervisorView.tsx'), 'utf8')
    const adminViewSrc = readFileSync(join(import.meta.dir, '../../src/components/aact/AdminView.tsx'), 'utf8')
    const campusAdminSrc = readFileSync(join(import.meta.dir, '../../src/components/campus/CampusAdmin.tsx'), 'utf8')

    // 1. /campus/counter/supervisor passes initialSection prop to SupervisorView
    expect(counterSrc).toContain('<SupervisorView initialSection={typeof section==="string"?section:undefined}/>')

    // 2. SupervisorView accepts initialSection, reads useSearchParams, initializes mainSection synchronously, and exposes aria-pressed
    expect(supervisorSrc).toContain('initialSection?: string')
    expect(supervisorSrc).toContain('useSearchParams')
    expect(supervisorSrc).toContain('resolveSupervisorSection')
    expect(supervisorSrc).toContain('aria-pressed={mainSection === s.key}')

    // 3. CampusAdmin reads useSearchParams and listens for aact-admin-tab campus section updates
    expect(campusAdminSrc).toContain('useSearchParams')
    expect(campusAdminSrc).toContain('aact-admin-tab')

    // 4. AdminView keeps <CampusAdmin /> intact while preserving campus section when setActiveTab switches via aact-admin-tab
    expect(adminViewSrc).toContain('<CampusAdmin />')
    expect(adminViewSrc).toMatch(/setActiveTab\(detail\.tab,\s*typeof detail\.section === 'string' \? detail\.section : undefined\)/)
  })
})
