import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

test('external Zoom opens one authorized tab and leaves the student portal open', async ({ page, context }) => {
  const origin = 'http://student-external-zoom.test'
  const meetingUrl = 'https://us02web.zoom.us/j/12345678901?pwd=qa-invitation'
  const dir = mkdtempSync(join(process.cwd(), '.student-external-zoom-'))
  const session = {
    id: 'external', title: 'محاضرة Zoom خارجية', description: null, programTitle: 'برنامج تجريبي', supervisorName: null,
    startsAt: '2030-04-02T11:08:00.000Z', endsAt: '2030-04-02T12:08:00.000Z',
    joinOpensAt: '2030-04-02T10:53:00.000Z', status: 'SCHEDULED', deliveryMode: 'EXTERNAL_LINK',
    provider: 'ZOOM_EXTERNAL', zoomInAcademy: false, canJoin: true,
  }
  let joins = 0
  let navigations = 0
  let allow = true
  let rolloutPaused = false
  try {
    const entry = join(dir, 'fixture.tsx'), output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {StudentLectures} from '@/components/aact/StudentLectures'
createRoot(document.getElementById('root')!).render(<StudentLectures programId="qa-program"/>)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    await page.clock.setFixedTime(new Date('2030-04-02T11:00:00Z'))
    await page.setViewportSize({ width: 390, height: 820 })
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url())
      if (url.href === meetingUrl) {
        navigations += 1
        return route.fulfill({ contentType: 'text/html', body: '<title>Zoom QA fixture</title><h1>Zoom join landing</h1>' })
      }
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width"><main id="root"></main><script type="module" src="/fixture.js"></script></html>' })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: readFileSync(output, 'utf8') })
      if (url.pathname === '/api/my/lectures') return route.fulfill({ json: { sessions: [rolloutPaused ? { ...session, externalZoomBlocked: true, canJoin: false } : session] } })
      if (url.pathname === '/api/my/lecture-videos') return route.fulfill({ json: { videos: [] } })
      if (url.pathname === '/api/my/lectures/external/join' && req.method() === 'POST') {
        joins += 1
        return allow
          ? route.fulfill({ json: { provider: 'ZOOM_EXTERNAL', meetingUrl } })
          : route.fulfill({ status: 403, json: { error: 'اللقاء غير متاح' } })
      }
      return route.fulfill({ status: 404 })
    })
    await page.goto(origin)
    const joinButton = page.getByRole('button', { name: 'انضم عبر Zoom (تبويب جديد)' }).first()
    await expect(joinButton).toBeEnabled()
    const opened = page.waitForEvent('popup')
    await joinButton.click()
    const popup = await opened
    await expect(popup.getByRole('heading', { name: 'Zoom join landing' })).toBeVisible()
    await expect(popup).toHaveURL(meetingUrl)
    expect(await popup.evaluate(() => window.opener === null)).toBe(true)
    await expect(page).toHaveURL(origin + '/')
    await popup.close()
    allow = false
    await joinButton.click()
    await expect.poll(() => joins).toBe(2)
    await expect.poll(() => context.pages().length).toBe(1)
    expect(navigations).toBe(1)
    await expect(page).toHaveURL(origin + '/')
    rolloutPaused = true
    await page.reload()
    await expect(page.getByText('الانضمام عبر Zoom الخارجي غير مفعّل حاليًا.').first()).toBeVisible()
    await expect(joinButton).toHaveCount(0)
    expect(joins).toBe(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
