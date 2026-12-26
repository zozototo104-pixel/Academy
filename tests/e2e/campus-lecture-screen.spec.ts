import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'

// Loopback-only synthetic lecture hall fixture. No live Zoom, media devices, or real accounts.
function assertLoopback(baseURL?: string) {
  const host = baseURL ? new URL(baseURL).hostname : ''
  if (!['localhost', '127.0.0.1'].includes(host)) throw new Error('Loopback only')
}

async function capture(page: Page, target: Page | Locator, filePath: string) {
  try {
    await target.screenshot({ path: filePath, animations: 'disabled', timeout: 15_000 })
  } catch (err) {
    if (page.context().browser()?.browserType().name() !== 'chromium') throw err
    const cdp = await page.context().newCDPSession(page)
    try {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(filePath, Buffer.from(res.data, 'base64'))
    } finally {
      await cdp.detach().catch(() => {})
    }
  }
}

type LectureFixture = {
  setJoin: (next: 'embedded' | 'external' | null) => void
  getSeat: () => number | null
}

async function setupLectureFixture(
  page: Page,
  baseURL: string,
  initialJoin: 'embedded' | 'external',
  disableWebGL = false,
): Promise<LectureFixture> {
  const origin = new URL(baseURL).origin
  let currentJoin: 'embedded' | 'external' | null = initialJoin
  let mySeat: number | null = null

  await page.addInitScript(({ disableWebGL }) => {
    Object.assign(window, { __lectureIframeLoads: 0 })
    if (disableWebGL) {
      Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined })
      const get = HTMLCanvasElement.prototype.getContext
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: function (type: string, ...args: unknown[]) {
          return type.startsWith('webgl') ? null : Reflect.apply(get, this, [type, ...args])
        },
      })
    }
  }, { disableWebGL })

  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      return route.abort()
    }
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: { id: 'qa-learner', role: 'STUDENT' } } })
    if (url.pathname === '/api/campus/context') {
      return route.fulfill({
        headers: { 'X-Campus-Viewer': JSON.stringify(['qa-learner', 'STUDENT']) },
        contentType: 'application/json',
        body: JSON.stringify({
          name: 'طالب تجريبي',
          role: 'STUDENT',
          admin: false,
          programs: [
            {
              id: 'prog-qa',
              title: 'دبلوم تجريبي',
              studyMode: 'HUMAN_LECTURER',
              state: 'active',
              lectures: true,
              study: true,
              humanSupervisor: true,
              applicantOnly: false,
            },
          ],
          cards: [],
          schedule: [],
          tickets: [],
          tasks: [],
          alerts: [],
        }),
      })
    }
    if (url.pathname === '/api/campus/today') {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [], count: 0 }) })
    }
    if (url.pathname === '/api/campus/presence' || url.pathname === '/api/campus/hub' || url.pathname === '/api/campus/announcements') {
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, tickets: [], notices: [], sessions: [], places: [], floors: [0, 0, 0] }) })
    }
    if (url.pathname === '/api/campus/board') {
      if (req.method() === 'GET' && !url.searchParams.get('id')) {
        const now = Date.now()
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            sessions: [
              {
                id: 'lec-qa',
                returnKey: 'rk-qa',
                title: 'محاضرة اختبار الشاشة',
                program: 'دبلوم تجريبي',
                programId: 'prog-qa',
                lecturer: 'د. اختبار',
                count: mySeat ? 1 : 0,
                startsAt: new Date(now - 5 * 60_000).toISOString(),
                endsAt: new Date(now + 55 * 60_000).toISOString(),
                open: true,
                live: true,
              },
            ],
          }),
        })
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as { seat?: number; zoom?: boolean } | null
        if (typeof body?.seat === 'number') mySeat = body.seat
        const people = [
          { seat: 1, mine: false, teacher: true, signal: '', zoom: false },
          ...(mySeat !== null ? [{ seat: mySeat, mine: true, teacher: false, signal: '', zoom: Boolean(body?.zoom) }] : []),
        ]
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            returnKey: 'rk-qa',
            manager: false,
            early: false,
            live: true,
            join: currentJoin,
            title: 'محاضرة اختبار الشاشة',
            attendance: null,
            people,
            board: null,
            hands: [],
            raised: false,
          }),
        })
      }
    }
    if (url.pathname === '/lecture-room/lec-qa') {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>غرفة اختبار</title>
<style>html,body{margin:0;height:100%;background:#0f172a;color:#fef3c7;display:grid;place-items:center;font-family:sans-serif;text-align:center}</style></head>
<body><div><strong id="state">بث تجريبي داخل الشاشة</strong></div>
<script>
try { window.top.__lectureIframeLoads = (window.top.__lectureIframeLoads || 0) + 1; } catch {}
window.addEventListener('message', function (e) {
  if (e.origin === location.origin && e.data && e.data.type === 'campus-start' && e.data.id === 'lec-qa') {
    document.getElementById('state').textContent = 'متصل بالبث التجريبي';
    window.parent.postMessage({ type: 'campus-zoom', id: 'lec-qa', connected: true }, location.origin);
  }
});
</script></body></html>`,
      })
    }
    return route.continue()
  })

  return {
    setJoin: next => { currentJoin = next },
    getSeat: () => mySeat,
  }
}

async function openLectureHall(page: Page) {
  await page.goto('/campus#directory')
  await page.getByRole('button', { name: 'خريطة المقر والقاعات' }).click()
  const map = page.locator('#campus-map')
  await expect(map).toBeVisible()
  await map.getByRole('button', { name: 'الثاني · الأنشطة' }).click()
  await map.getByRole('button', { name: /قاعة المحاضرات/ }).first().click()
  await map.getByRole('button', { name: 'انتقل الآن' }).click()
  const dialog = page.locator('dialog[data-campus-window="room"]')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'دخول القاعة · محاضرة اختبار الشاشة' }).click()
  return dialog
}

test('student picks a seat and watches the lecture on the projected 3D board without reload on seat switch or expand', async ({ page, baseURL }, testInfo) => {
  assertLoopback(baseURL)
  test.setTimeout(180_000)
  const fixture = await setupLectureFixture(page, baseURL!, 'embedded')
  const dialog = await openLectureHall(page)

  await expect(dialog.getByText('المقعد لا يسجّل حضورًا رسميًا')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)

  await dialog.getByRole('button', { name: /^مقعد 3 / }).click()
  await expect(dialog.getByText('جلست في مقعد 3')).toBeVisible()
  expect(fixture.getSeat()).toBe(3)

  await dialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' }).click()
  const surface = dialog.locator('[aria-label="شاشة قاعة المحاضرة"]')
  await expect(surface.locator('iframe[title="لقاء Zoom المباشر"]')).toHaveCount(1)
  await expect(dialog.getByText('أبلغ Zoom عن الاتصال. اعتماد الحضور بيد المحاضر.')).toBeVisible()
  expect(await page.evaluate(() => Number(Reflect.get(window, '__lectureIframeLoads') || 0))).toBe(1)

  const canvas = dialog.locator('canvas[aria-label="مقاعد القاعة المباشرة"]')
  const hasCanvas = await canvas.isVisible()
  const shotsDir = process.env.LECTURE_SHOTS_DIR
  if (shotsDir) mkdirSync(shotsDir, { recursive: true })
  const engine = testInfo.project.name

  if (hasCanvas) {
    await expect(canvas).toHaveAttribute('data-cast', 'ready', { timeout: 60_000 })
    const canvasBox = await canvas.boundingBox()
    const surfaceBox = await surface.boundingBox()
    expect(canvasBox).not.toBeNull()
    expect(surfaceBox).not.toBeNull()
    expect(surfaceBox!.x).toBeGreaterThanOrEqual(canvasBox!.x - 1)
    expect(surfaceBox!.y).toBeGreaterThanOrEqual(canvasBox!.y - 1)
    expect(surfaceBox!.x + surfaceBox!.width).toBeLessThanOrEqual(canvasBox!.x + canvasBox!.width + 1)
    expect(surfaceBox!.y + surfaceBox!.height).toBeLessThanOrEqual(canvasBox!.y + canvasBox!.height + 1)
    expect(surfaceBox!.width).toBeGreaterThan(80)
    expect(surfaceBox!.height).toBeGreaterThan(40)
    expect(surfaceBox!.y + surfaceBox!.height).toBeLessThan(canvasBox!.y + canvasBox!.height * 0.55)
    if (shotsDir) {
      await canvas.scrollIntoViewIfNeeded()
      await capture(page, page, path.join(shotsDir, `lecture-projected-${engine}.png`))
    }
  }

  // Switching seats must keep the exact same mounted iframe without reloading it.
  await dialog.getByRole('button', { name: /^مقعد 7 / }).click()
  await expect(dialog.getByText('جلست في مقعد 7')).toBeVisible()
  expect(fixture.getSeat()).toBe(7)
  expect(await page.evaluate(() => Number(Reflect.get(window, '__lectureIframeLoads') || 0))).toBe(1)

  if (hasCanvas) {
    const expandBtn = dialog.getByRole('button', { name: 'تكبير شاشة المحاضرة' })
    await expandBtn.click()
    await expect(dialog.getByRole('button', { name: 'العودة إلى المقاعد' })).toHaveAttribute('aria-pressed', 'true')
    const canvasBox = await canvas.boundingBox()
    const expandedBox = await surface.boundingBox()
    expect(expandedBox!.width).toBeGreaterThanOrEqual(canvasBox!.width * 0.9)
    expect(await page.evaluate(() => Number(Reflect.get(window, '__lectureIframeLoads') || 0))).toBe(1)
    if (shotsDir) {
      await canvas.scrollIntoViewIfNeeded()
      await capture(page, page, path.join(shotsDir, `lecture-expanded-${engine}.png`))
    }

    await dialog.getByRole('button', { name: 'العودة إلى المقاعد' }).click()
    await expect(dialog.getByRole('button', { name: 'تكبير شاشة المحاضرة' })).toHaveAttribute('aria-pressed', 'false')
    const restoredCanvasBox = await canvas.boundingBox()
    const restoredBox = await surface.boundingBox()
    expect(restoredBox!.y + restoredBox!.height).toBeLessThan(restoredCanvasBox!.y + restoredCanvasBox!.height * 0.55)
    expect(await page.evaluate(() => Number(Reflect.get(window, '__lectureIframeLoads') || 0))).toBe(1)
  }

  // Ending embedded Zoom eligibility removes the lecture iframe on the next room poll.
  fixture.setJoin(null)
  await expect(page.locator('iframe')).toHaveCount(0, { timeout: 15_000 })
})

test('external lecture provider stays isolated outside the 3D screen without an iframe', async ({ page, baseURL }) => {
  assertLoopback(baseURL)
  await setupLectureFixture(page, baseURL!, 'external')
  const dialog = await openLectureHall(page)
  await expect(dialog.getByText('خيارات الانضمام خارج المقر')).toBeVisible()
  await expect(dialog.getByText('اعتماد الحضور بيد المحاضر')).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
})

test('lecture hall falls back cleanly without WebGL2 while keeping seats and Zoom screen usable', async ({ page, baseURL }) => {
  assertLoopback(baseURL)
  await setupLectureFixture(page, baseURL!, 'embedded', true)
  const dialog = await openLectureHall(page)
  await expect(dialog.locator('canvas')).toHaveCount(0)
  await dialog.getByRole('button', { name: /^مقعد 4 / }).click()
  await expect(dialog.getByText('جلست في مقعد 4')).toBeVisible()
  await dialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' }).click()
  const surface = dialog.locator('[aria-label="شاشة قاعة المحاضرة"]')
  await expect(surface.locator('iframe[title="لقاء Zoom المباشر"]')).toHaveCount(1)
  await expect(dialog.getByText('أبلغ Zoom عن الاتصال. اعتماد الحضور بيد المحاضر.')).toBeVisible()
})
