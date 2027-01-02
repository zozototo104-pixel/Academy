import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { GET as renderRoom } from '../../src/app/lecture-room/[sessionId]/route'

const academy = 'https://academy-zoom.test'
const sessionId = 'mobile-fixture'
const roomUrl = `${academy}/lecture-room/${sessionId}`
const roomScript = readFileSync('public/lecture-room-client.js', 'utf8')
const fixtureSignature = 'isolated-zoom-fixture-signature'
const fixturePassword = 'isolated-passcode'
// Browser/DOM coverage only: the real vendor and any real meeting are never reached.
const fakeZoom = `
window.ZoomMtg = {
  preLoadWasm() {}, prepareWebSDK() {},
  i18n: { load(language) {
    if (language !== 'en-US') throw new Error('wrong fixture language');
    return Promise.resolve().then(() => { window.__languageReady = true; });
  } },
  init(config) {
    if (!window.__languageReady) throw new Error('SDK initialized before language resources');
    window.__returnUrl = config.leaveUrl;
    config.success();
  },
  inMeetingServiceListener() {},
  leaveMeeting(config) { config.success(); },
  join(config) {
    window.__joinCount = (window.__joinCount || 0) + 1;
    window.__credentialsOnlyInSdk = config.signature === "${fixtureSignature}" && config.passWord === "${fixturePassword}";
    const evidence = document.createElement('button');
    evidence.textContent = 'غادر قاعة الاختبار';
    evidence.onclick = () => location.href = window.__returnUrl;
    document.body.appendChild(evidence);
    config.success();
  }
}`

for (const { width, campus } of [
  { width: 320, campus: false }, { width: 390, campus: false },
  { width: 430, campus: false }, { width: 390, campus: true },
]) {
  const entry = campus ? roomUrl + '?campusProgram=program_A' : roomUrl
  const destination = campus ? '/campus/lectures/program_A?view=meetings' : '/dashboard?tab=lectures'
  test(`in-Academy mobile Zoom at ${width}px (synthetic SDK${campus ? ' · campus board' : ''})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 })
    const errors: string[] = []
    const sent: string[] = []
    const cdn: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', async route => {
      const request = route.request()
      const u = new URL(request.url())
      if (u.origin === academy) {
        if (u.pathname === `/lecture-room/${sessionId}`) {
          const shell = await renderRoom(new Request(request.url()), { params: Promise.resolve({ sessionId }) })
          return route.fulfill({ status: shell.status, headers: Object.fromEntries(shell.headers.entries()), body: await shell.text() })
        }
        if (u.pathname === '/lecture-room-client.js') return route.fulfill({ contentType: 'application/javascript', body: roomScript })
        if (u.pathname === `/api/my/lectures/${sessionId}/join`) {
          expect(request.method()).toBe('POST')
          expect(u.searchParams.toString()).toBe('view=client')
          sent.push(u.pathname)
          return route.fulfill({ json: { zoomSdk: { signature: fixtureSignature, sdkKey: 'isolated-sdk-key', meetingNumber: '12345678901', userName: 'طالب تجريبي', password: fixturePassword } } })
        }
        if (u.pathname === '/dashboard' || u.pathname === '/campus/lectures/program_A') return route.fulfill({ contentType: 'text/html', body: 'محاضرات الاختبار' })
        if (u.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
      }
      if (u.origin === 'https://source.zoom.us') {
        cdn.push(u.pathname)
        return route.fulfill({ contentType: 'application/javascript', body: u.pathname === '/6.2.0/zoom-meeting-6.2.0.min.js' ? fakeZoom : '' })
      }
      errors.push(u.origin)
      return route.abort()
    })
    await page.goto(entry)
    const join = page.getByRole('button', { name: 'انضم إلى القاعة' })
    await expect(join).toBeEnabled()
    expect(sent).toEqual([])
    expect(cdn).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const box = await join.boundingBox()
    expect(box?.height).toBeGreaterThanOrEqual(44)
    await join.click()
    const leave = page.getByRole('button', { name: 'غادر قاعة الاختبار' })
    await expect(leave).toBeVisible()
    expect(sent).toHaveLength(1)
    expect(cdn.at(-1)).toBe('/6.2.0/zoom-meeting-6.2.0.min.js')
    expect(cdn.every(path => path.startsWith('/6.2.0/'))).toBe(true)
    await expect(page).toHaveURL(entry)
    expect(await page.evaluate(() => {
      const mock = window as Window & { __joinCount?: number; __credentialsOnlyInSdk?: boolean }
      return [mock.__joinCount, mock.__credentialsOnlyInSdk, localStorage.length, sessionStorage.length]
    })).toEqual([1, true, 0, 0])
    const html = await page.content()
    expect(html).not.toContain(fixtureSignature)
    expect(html).not.toContain(fixturePassword)
    await leave.click()
    await expect(page).toHaveURL(academy + destination)
    expect(errors).toEqual([])
  })
}
