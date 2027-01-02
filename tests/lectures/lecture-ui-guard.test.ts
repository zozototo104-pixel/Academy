import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Guards for the student lectures UI: the meeting link may only ever come
// from the join response at click time, the tab must be server-gated, and
// progress saving must target the lectures progress endpoint only.

const root = join(import.meta.dir, '../..')
const component = readFileSync(join(root, 'src/components/aact/StudentLectures.tsx'), 'utf8')
const dashboard = readFileSync(join(root, 'src/components/aact/DashboardView.tsx'), 'utf8')
const shell = readFileSync(join(root, 'src/components/aact/Shell.tsx'), 'utf8')
const listRoute = readFileSync(join(root, 'src/app/api/my/lectures/route.ts'), 'utf8')

describe('student lectures UI guards', () => {
  test('join is a click-time POST and the link opens from its response only', () => {
    expect(component).toContain('/join')
    expect(component).toContain("method: 'POST'")
    expect(component).toContain('window.open(res.meetingUrl')
    // The external Zoom tab starts blank and only receives the authorized response URL.
    expect(component).toContain("window.open('about:blank', '_blank')")
    expect(component).toContain("externalTab.opener = null")
    expect(component).toContain("res.provider !== 'ZOOM_EXTERNAL'")
    expect(component).toContain('externalTab.location.replace(res.meetingUrl)')
    expect(component).not.toMatch(/\bs\.meetingUrl/)
    expect(component).not.toContain('session.meetingUrl')
    expect(component).not.toContain('href={embeddedZoom?.meetingUrl}')
    expect(component).toContain("s.zoomInAcademy === true || s.provider === 'ZOOM'")
    expect(component).toContain("} else if (zoomInAcademy) {")
  })

  test('component uses the server-provided join window and handles 404', () => {
    expect(component).toContain('joinOpensAt')
    expect(component).toContain('e?.status === 404')
    expect(component).toContain('/api/my/lecture-videos')
    expect(component).toContain('/progress')
    expect(component).not.toContain('storageKey')
  })

  test('selected recording opens in a modal with its own player instance and stable selection', () => {
    expect(component).toContain('<Dialog open={Boolean(activeWatch)}')
    expect(component).toContain('key={activeWatch.video.id}')
    expect(component).toContain('requestId !== watchRequestRef.current')
    expect(component).toContain('setActiveWatch({ video, watch })')
    expect(component).toContain('onEnded={() => void markWatched(activeWatch.video)}')
    expect(component).toContain('saveProgress(activeWatch.video.id, positionSec, watchedPercent)')
    expect(component).not.toContain('<div className="mb-4 space-y-2">\n              <LecturePlayer')
  })

  test('admin and supervisor mobile notifications use the real notification bell without redirecting', () => {
    expect(shell).toContain("user && (user.role === 'ADMIN' || user.role === 'SUPERVISOR') ? (")
    // The real mobile bell still renders, but the viewer key must
    // remount it so previous-account notification state cannot survive.
    expect(shell).toContain('<NotificationBell key={JSON.stringify([user.id, user.role])} mobile />')
    expect(shell).toContain('aria-label="إغلاق الإشعارات"')
    expect(shell).toContain("onClick={openMobileNotifications}")
    expect(shell).toContain("if (mobile) setMobileMenuOpen(false)")
    expect(shell).toContain("api('/api/notifications', { method: 'PATCH'")
  })

  test('dashboard tab is gated by a server probe, not a client flag', () => {
    expect(dashboard).toContain('lecturesVisible')
    expect(dashboard).toContain("fetch('/api/my/lectures'")
    expect(dashboard).toContain('value="lectures"')
    expect(dashboard).toContain('<StudentLectures key={active?.program.id} programId={active?.program.id} />')
    expect(dashboard).toContain("'lectures'")
  })

  test('lectures list returns 404 when the student has no enabled program', () => {
    expect(listRoute).toContain('غير متاحة لبرامجك')
    expect(listRoute).toContain('status: 404')
  })
})
