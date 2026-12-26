import { expect, test, type Locator } from '@playwright/test'

const local = process.env.BROWSER_JOURNEY_LOCAL === '1' &&
  process.env.E2E_BASE_URL === 'https://127.0.0.1:3443'
test.use({
  isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 },
  ignoreHTTPSErrors: local,
})

async function reachable(item: Locator) {
  await item.scrollIntoViewIfNeeded()
  await expect(item).toBeInViewport({ ratio: 0.98 })
  await item.tap({ trial: true })
}

test('campus phone without WebGL reaches both faculty services and returns to reception', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  await page.addInitScript(() => {
    const canvas = HTMLCanvasElement.prototype
    canvas.getContext = new Proxy(canvas.getContext, {
      apply(target, self, args) {
        return /webgl/i.test(args[0]) ? null : Reflect.apply(target, self, args)
      },
    })
  })
  await page.goto('/campus', { waitUntil: 'domcontentloaded' })
  const reception = page.getByRole('button', { name: /^مسؤولة الاستقبال/ })
  // Weak-device fallback is a usable office directory, not a dead scene:
  // retry stays available and the simplified view fits the phone width.
  await expect(page.getByRole('button', { name: 'إعادة تشغيل التجوّل' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
  await reachable(page.getByRole('heading', {name: /تعذّر تشغيل العرض/}).locator('..').getByRole('link', {name:'خروج'}))
  await reachable(reception)
  await reception.tap()
  const panel = page.getByRole('region', { name: /^حوار / })
  const question = panel.getByLabel('سؤال للدليل')
  await question.fill('من مشرفي؟')
  await panel.getByRole('button', { name: 'إرسال', exact: true }).tap()
  await expect(panel.getByRole('button', { name: /زيارة .*مشرف/ })).toBeVisible()
  const guestApplication = panel.getByRole('link', { name: 'البرامج والتقديم', exact: true })
  await expect(guestApplication).toHaveAttribute('href', '/apply')
  await reachable(guestApplication)
  await expect(panel.locator('a[href^="/dashboard"]')).toHaveCount(0)
  for (const [label, office, guidance] of [
    ['أسأل مشرفي', /مشرف/, 'يظهر اسم المشرف بعد القبول والتعيين'],
    ['أحضر محاضرة', /محاضِ?ر/, 'تظهر محاضرات الدفعة بعد تفعيل الدراسة بمحاضر بشري'],
  ] as const) {
    await panel.getByRole('tab', { name: 'خيارات الموظف' }).tap()
    const visit = panel.getByRole('button', { name: label, exact: true })
    await reachable(visit)
    await visit.tap()
    await expect(panel.getByRole('heading', { name: office }).first()).toBeVisible()
    await expect(panel.getByRole('tab', { name: 'المحادثة' })).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByText(guidance, { exact: false })).toBeVisible()
    await expect(guestApplication).toHaveAttribute('href', '/apply')
    await reachable(guestApplication)
    await expect(panel.locator('a[href^="/dashboard"]')).toHaveCount(0)
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await panel.getByRole('tab', { name: 'خيارات الموظف' }).tap()
    const back = panel.getByRole('button', { name: 'خدمة أخرى من الاستقبال' })
    await reachable(back)
    await back.tap()
    await expect(question).toHaveValue('')
  }
  const close = panel.getByRole('button', { name: 'العودة إلى الدليل' })
  await reachable(close)
  await close.tap()
  await expect(panel).toHaveCount(0)
  await reachable(reception)
})

test('the library reading dialog exposes the material title as its accessible name', async ({ page }) => {
  test.skip(!local, 'Use the isolated browser runner with synthetic library responses')
  const id = 'reader-accessibility-fixture'
  const title = 'مادة اختبار القارئ'
  const excerpt = 'هذه فقرة اصطناعية من مادة الاختبار.'
  const readRequests: string[][] = []
  await page.route(/\/api\/public\/academic-research(?:\?|$)/, route =>
    route.fulfill({ json: { submissions: [], pagination: { hasMoreSubmissions: false } } }))
  await page.route(/\/api\/campus\/library(?:\?|$)/, async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { items: [{ id, title, readable: true }], more: false, programs: [] } })
      return
    }
    const body = new URLSearchParams(route.request().postData() ?? '')
    readRequests.push(['id', 'kind', 'action', 'reader'].map(key => body.get(key) ?? ''))
    await route.fulfill({ contentType: 'text/plain; charset=utf-8', body: excerpt })
  })

  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'المكتبة العامة · الأبحاث والكتب وشروح الوحدات', exact: true }).tap()
  const library = page.getByRole('dialog', { name: 'المكتبة العامة', exact: true })
  await library.getByRole('button', { name: 'الكتب وشروح الوحدات', exact: true }).tap()
  await library.getByRole('button', { name: 'مطالعة', exact: true }).tap()
  const reader = page.getByRole('dialog', { name: title, exact: true })
  const article = reader.getByRole('article')
  await expect(article).toBeVisible()
  await expect(article).toHaveText(excerpt)
  expect(readRequests).toEqual([[id, 'book', 'read', '1']])
  await reader.getByRole('button', { name: 'رجوع', exact: true }).tap()
  await expect(reader).toHaveCount(0)
  await expect(library.getByRole('heading', { name: title, exact: true })).toBeVisible()
})

test('employee chat keeps its draft and in-flight reply when switching mobile tabs', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  let reply!: () => void
  let calls = 0
  await page.route('**/api/campus/talk', async route => {
    calls++
    if (calls === 1) await new Promise<void>(resolve => { reply = resolve })
    await route.fulfill({ json: { desk: 'research', source: 'ai', answer: 'هذا الرد التجريبي من المكتب.' } })
  })
  await page.goto('/campus#desk=research', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: 'حوار مسؤولة البحوث والشهادات' })
  const chat = panel.getByRole('tab', { name: 'المحادثة' })
  const options = panel.getByRole('tab', { name: 'خيارات الموظف' })
  const input = panel.getByRole('textbox', { name: 'سؤال للدليل' })
  const send = panel.getByRole('button', { name: 'إرسال', exact: true })
  await expect(chat).toHaveAttribute('aria-selected', 'true')
  // Don't scroll the composer into view; it should already be visible.
  await expect(input).toBeInViewport({ ratio: 0.98 })
  await input.fill('كيف أراجع بحثي؟')
  await options.tap()
  await expect(options).toHaveAttribute('aria-selected', 'true')
  await expect(input).toBeHidden()
  await expect(panel.getByRole('button', { name: 'خريطة المقر والقاعات' })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'رابط المكتب' })).toBeVisible()
  await chat.tap()
  await expect(input).toHaveValue('كيف أراجع بحثي؟')
  await send.tap()
  await expect(panel.getByText('جارٍ تجهيز الرد…')).toBeVisible()
  await expect.poll(() => calls).toBe(1)
  await options.tap()
  await expect(input).toBeHidden()
  reply()
  await chat.tap()
  const log = panel.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
  await expect(log.getByText('هذا الرد التجريبي من المكتب.')).toBeVisible()
  await expect(input).toHaveValue('')
  await expect(input).toBeInViewport({ ratio: 0.98 })
  await input.fill('وهل أحتاج مستندًا؟')
  await send.tap()
  await expect(log.getByText('هذا الرد التجريبي من المكتب.')).toHaveCount(2)
  await expect(log.getByText('كيف أراجع بحثي؟')).toBeAttached()
  await expect(log.getByText('وهل أحتاج مستندًا؟')).toBeVisible()
  expect(calls).toBe(2)
})

// Muse integration acceptance for Hammoud's staff-asset recovery. The shared
// woman-suit model backs every generic desk, so fault-injecting that one file
// proves the staff path without touching scene or server code.
// CI renders WebGL in software, so the main thread can stay saturated long
// after the scene reports ready and a default 15s tap dispatch times out
// mid-action (run 50099562903: map and restart taps). Give scene taps the
// same generous budget as the readiness waits; assertions stay unchanged.
async function tapScene(item: Locator) {
  await item.tap({ timeout: 90_000 })
}

async function expectCampusSceneReady(page: import('@playwright/test').Page) {
  const canvas = page.locator('main canvas').first()
  await expect(page.getByRole('button', { name: 'ماذا تحتاج اليوم؟' })).toBeVisible({ timeout: 100_000 })
  await expect(canvas).toHaveAttribute('data-visitor', 'ready', { timeout: 30_000 })
  await expect(canvas).toHaveAttribute('data-academy-seal', 'ready', { timeout: 30_000 })
  await expect(page.getByRole('alert').filter({ hasText: 'عناصر ناقصة' })).toHaveCount(0)
  return canvas
}

async function expectStaffCharactersReady(page: import('@playwright/test').Page, canvas: Locator) {
  await expect(canvas).toHaveAttribute('data-staff', 'ready', { timeout: 60_000 })
  await expect(canvas).toHaveAttribute('data-characters', /\bresearch\b/, { timeout: 15_000 })
  await expect(page.getByRole('alert').filter({ hasText: 'عناصر ناقصة' })).toHaveCount(0)
}

test('stalled staff model times out, recovers, and lightweight view releases the scene', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  test.setTimeout(240_000)
  const requestTimes: number[] = []
  let sealRequests = 0
  let released = false
  const requestsAfterRelease: Array<{ path: string; observedAt: number; startTime: () => number }> = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path === '/aact-logo.png') sealRequests++
    if (released && path.startsWith('/campus/')) {
      requestsAfterRelease.push({ path, observedAt: Date.now(), startTime: () => request.timing().startTime })
    }
  })
  await page.route('**/woman-suit.glb*', route => {
    requestTimes.push(Date.now())
    // Leave only the first staff request unanswered; the character loader's
    // own deadline must abort it and issue the retry.
    if (requestTimes.length === 1) return
    return route.continue()
  })

  await page.goto('/campus', { waitUntil: 'domcontentloaded' })
  const canvas = await expectCampusSceneReady(page)
  await expectStaffCharactersReady(page, canvas)
  expect(requestTimes).toHaveLength(2)
  expect(requestTimes[1] - requestTimes[0]).toBeGreaterThanOrEqual(7_500)
  expect(requestTimes[1] - requestTimes[0]).toBeLessThan(20_000)
  expect(sealRequests).toBe(1)

  // The recovered shared model includes the independently titled research
  // office; reaching it must not fall back to a degraded-staff alert.
  await tapScene(page.getByRole('button', { name: 'الخريطة', exact: true }))
  await tapScene(page.getByText('وصول مباشر إلى الخدمات', { exact: true }))
  await tapScene(page.getByRole('button', { name: 'البحوث والشهادات', exact: true }))
  const dialogue = page.getByRole('region', { name: 'حوار مسؤولة البحوث والشهادات' })
  await expect(dialogue.getByRole('heading', { name: 'مسؤولة البحوث والشهادات' })).toBeVisible()
  await expect(canvas).toHaveAttribute('data-floor', '1')
  await tapScene(dialogue.getByRole('button', { name: 'إغلاق والعودة للمشي' }))
  await expect(page.getByRole('button', { name: /تحدث مع مسؤولة البحوث والشهادات/ })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'عناصر ناقصة' })).toHaveCount(0)

  const lightweight = page.getByRole('button', { name: 'العرض الخفيف', exact: true })
  await lightweight.evaluate(element => {
    element.addEventListener('click', () => {
      document.documentElement.dataset.qaLightweightClickAt = String(performance.timeOrigin + performance.now())
    }, { capture: true, once: true })
  })
  released = true
  await tapScene(lightweight)
  await expect(page.getByRole('heading', { name: 'دليل مكاتب الأكاديمية' })).toBeVisible()
  await expect(page.locator('main canvas')).toHaveCount(0)
  await expect(page).toHaveURL(/#directory$/)
  await expect(page.getByRole('button', { name: /^مسؤولة البحوث والشهادات/ })).toBeVisible()
  await page.waitForTimeout(750)
  const clickAt = await page.evaluate(() => Number(document.documentElement.dataset.qaLightweightClickAt) || null)
  expect(clickAt, 'The lightweight button must record its real click').not.toBeNull()
  const requests = requestsAfterRelease.map(({ path, observedAt, startTime }) => {
    const startedAt = startTime()
    return {
      path, observedAt, startedAt,
      deltaFromClickMs: clickAt !== null && Number.isFinite(startedAt) && startedAt > 0 ? startedAt - clickAt : null,
    }
  })
  // The listener is armed before tapping so it cannot miss a request.
  // Exclude only loads proven to have started before the real click.
  const requestsStartedAfterRelease = requests.filter(request =>
    request.deltaFromClickMs === null || request.deltaFromClickMs >= 0)
  if (requestsStartedAfterRelease.length) {
    // The failed browser job keeps text logs even when the trace is not uploaded.
    // Log only a public model basename (or a generic label) and relative times.
    console.log('CAMPUS_LIGHTWEIGHT_TIMING: ' + JSON.stringify(requests.map(request => ({
      asset: /^\/campus\/models\/[a-z0-9_-]+\.glb$/i.test(request.path)
        ? request.path.split('/').at(-1) : 'other-campus-request',
      requestStartOffsetMs: request.deltaFromClickMs,
      observedOffsetMs: clickAt === null ? null : request.observedAt - clickAt,
    }))))
    await test.info().attach('lightweight-transition-timing', {
      body: JSON.stringify({ clickAt, requests }, null, 2),
      contentType: 'application/json',
    })
  }
  expect(requestsStartedAfterRelease.map(request => request.path)).toEqual([])

  // Releasing must not poison the next scene: starting 3D again recreates it
  // and loads the staff model for the new scene.
  released = false
  await tapScene(page.getByRole('button', { name: 'تشغيل التجوّل الثلاثي الأبعاد' }))
  const restarted = await expectCampusSceneReady(page)
  await expectStaffCharactersReady(page, restarted)
  // Under software WebGL the restarted scene can itself hit the loader's 8s
  // deadline once (run 50101851175); recovery is still bounded, and any
  // fourth request must be that deadline retry, not a duplicate load.
  expect(requestTimes.length).toBeGreaterThanOrEqual(3)
  expect(requestTimes.length).toBeLessThanOrEqual(4)
  if (requestTimes.length === 4) {
    expect(requestTimes[3] - requestTimes[2]).toBeGreaterThanOrEqual(7_500)
  }
})

for (const failures of [1, 3]) {
  test(`staff model recovers after ${failures} HTTP 503 response${failures === 1 ? '' : 's'}`, async ({ page }) => {
    test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
    test.setTimeout(240_000)
    const requestTimes: number[] = []
    let attempts = 0
    await page.route('**/woman-suit.glb*', route => {
      requestTimes.push(Date.now())
      return ++attempts <= failures
        ? route.fulfill({ status: 503, body: 'offline' })
        : route.continue()
    })

    await page.goto('/campus', { waitUntil: 'domcontentloaded' })
    const canvas = page.locator('main canvas').first()
    if (failures === 3) {
      // Exhaustion leaves the desks empty with a restart offer, never a
      // primitive capsule presented as the final staff member.
      const alert = page.getByRole('alert').filter({ hasText: 'عناصر ناقصة (1)' })
      await expect(alert).toBeVisible({ timeout: 100_000 })
      await expect(canvas).toHaveAttribute('data-staff', 'degraded', { timeout: 15_000 })
      expect(attempts).toBe(3)
      // Switching floors must not bypass the automatic retry cap.
      await tapScene(page.getByRole('button', { name: 'المكتبة العامة' }))
      await expect(canvas).toHaveAttribute('data-floor', '1', { timeout: 20_000 })
      await page.waitForTimeout(600)
      expect(attempts).toBe(3)
      await tapScene(page.getByRole('button', { name: 'إغلاق المكتبة ×' }))
      await tapScene(alert.getByRole('button', { name: 'إعادة تشغيل المشهد' }))
    }
    const readyCanvas = await expectCampusSceneReady(page)
    await expectStaffCharactersReady(page, readyCanvas)
    // After exhaustion the restart can hit the 8s loader deadline once under
    // software WebGL (run 50101851175); allow only that bounded extra retry.
    expect(attempts).toBeGreaterThanOrEqual(failures + 1)
    expect(attempts).toBeLessThanOrEqual(failures + (failures === 3 ? 2 : 1))
    if (attempts === failures + 2) {
      expect(requestTimes.at(-1)! - requestTimes.at(-2)!).toBeGreaterThanOrEqual(7_500)
    }
  })
}

// Muse integration acceptance (Haris 2026-12-17 «حط الملاحظات وابدا عدل»):
// shared desk links and card collapse are provable without the 3D scene, so
// this stays in the lightweight directory and never loads campus assets.
test('shared desk link opens research in the light directory, card folds, hash follows the desk', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  const sceneAssetRequests: string[] = []
  let logoRequests = 0
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/campus/')) sceneAssetRequests.push(path)
    if (path === '/aact-logo.png') logoRequests++
  })

  await page.goto('/campus#desk=research', { waitUntil: 'domcontentloaded' })
  const research = page.getByRole('region', { name: 'حوار مسؤولة البحوث والشهادات' })
  await expect(research.getByRole('heading', { name: 'مسؤولة البحوث والشهادات' })).toBeVisible()
  await expect(page).toHaveURL(/#desk=research$/)
  // A desk link opens the light directory only: no empty canvas may remain
  // behind it and no campus asset is requested before explicit walk start.
  await expect(page.locator('main canvas')).toHaveCount(0)
  expect(sceneAssetRequests).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)

  // The share button must hand back this desk's own link, not another desk's.
  await research.getByRole('tab', { name: 'خيارات الموظف' }).tap()
  await research.getByRole('button', { name: 'رابط المكتب', exact: true }).tap()
  await expect(research.getByLabel('رابط المكتب للمشاركة')).toHaveValue(/\/campus#desk=research$/)

  // Folding the card hides its content but keeps the desk and its controls.
  const fold = research.getByRole('button', { name: 'طيّ بطاقة الحوار', exact: true })
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await fold.tap()
  const unfold = research.getByRole('button', { name: 'إظهار بطاقة الحوار', exact: true })
  await expect(unfold).toHaveAttribute('aria-expanded', 'false')
  await expect(research.locator('#campus-dialogue-content')).toBeHidden()
  await expect(research.getByRole('heading', { name: 'مسؤولة البحوث والشهادات' })).toBeVisible()
  await unfold.tap()
  await expect(research.locator('#campus-dialogue-content')).toBeVisible()

  // A second shared link switches desks in place and the address follows.
  await page.evaluate(() => { window.location.hash = '#desk=finance-scholarships' })
  const finance = page.getByRole('region', { name: 'حوار مسؤولة الدفع والمنح' })
  await expect(finance.getByRole('heading', { name: 'مسؤولة الدفع والمنح' })).toBeVisible()
  await expect(page).toHaveURL(/#desk=finance-scholarships$/)
  await expect(research).toHaveCount(0)

  // Closing returns to the directory (logo shown, still no 3D assets), and
  // reopening research from the directory restores its desk link.
  await finance.getByRole('button', { name: 'العودة إلى الدليل', exact: true }).tap()
  await expect(page.getByRole('heading', { name: 'دليل مكاتب الأكاديمية' })).toBeVisible()
  await expect(page).toHaveURL(/#directory$/)
  await expect.poll(() => logoRequests).toBeGreaterThanOrEqual(1)
  expect(sceneAssetRequests).toEqual([])
  const researchButton = page.getByRole('button', { name: /^مسؤولة البحوث والشهادات/ })
  await reachable(researchButton)
  await researchButton.tap()
  await expect(research.getByRole('heading', { name: 'مسؤولة البحوث والشهادات' })).toBeVisible()
  await expect(page).toHaveURL(/#desk=research$/)
  expect(sceneAssetRequests).toEqual([])
})

// Haris iPhone acceptance blockers, 2026-12-17, preview 0d15d9d: reception
// rendered with no visitor and no receptionist behind a visitor-only alert,
// and map -> research opened its card over a close blue surface with no
// desk or person. CI green did not catch either. This gate therefore needs
// scene-owned, non-sensitive canvas markers (Hammoud): data-characters is
// the comma-separated ids actually attached and visible-ready (visitor plus
// every staff desk), data-speaker is the framed desk id, and data-camera /
// data-camera-target are "x,y,z" for the dialogue frame. Until the scene
// publishes them and the people really attach, this test stays red by
// design; do not weaken it to dialogue text or floor/position alone.
test('iPhone gate: characters attach and map research frames desk and person', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  test.setTimeout(240_000)
  await page.goto('/campus', { waitUntil: 'domcontentloaded' })
  const canvas = await expectCampusSceneReady(page)
  await expect.poll(async () => {
    const ids = (await canvas.getAttribute('data-characters'))?.split(',') ?? []
    return ['visitor', 'reception', 'research'].every(id => ids.includes(id))
  }, { timeout: 30_000 }).toBe(true)
  // Scope to the campus <main>: Next.js injects its route announcer
  // (role="alert", shadow DOM at the end of <body>) on every App Router
  // page, so a page-wide count is 1 even with every character attached
  // (run 50117020627, both browsers). The campus degraded banner lives
  // inside <main>, so a real missing-element alert still fails here.
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0)

  await tapScene(page.getByRole('button', { name: 'الخريطة', exact: true }))
  await tapScene(page.getByText('وصول مباشر إلى الخدمات', { exact: true }))
  await tapScene(page.getByRole('button', { name: 'البحوث والشهادات', exact: true }))
  const dialogue = page.getByRole('region', { name: 'حوار مسؤولة البحوث والشهادات' })
  await expect(dialogue.getByRole('heading', { name: 'مسؤولة البحوث والشهادات' })).toBeVisible()
  await expect(canvas).toHaveAttribute('data-floor', '1')
  await expect(canvas).toHaveAttribute('data-position', '-12.00,-2.90')
  await expect(canvas).toHaveAttribute('data-speaker', 'research')
  // Leave the actual desk in view above the open conversation on small phones.
  await expect.poll(() => dialogue.evaluate(panel => {
    const scene = panel.closest('main')?.querySelector(':scope > canvas')?.getBoundingClientRect()
    const top = panel.getBoundingClientRect().top
    return !!scene && top >= innerHeight * .28 && scene.top === 0 && scene.bottom >= top && scene.height < innerHeight * .5
  })).toBe(true)
  await expect.poll(async () => {
    const parse = (value: string | null) => value?.split(',').map(Number) ?? []
    const camera = parse(await canvas.getAttribute('data-camera'))
    const target = parse(await canvas.getAttribute('data-camera-target'))
    if (camera.length !== 3 || target.length !== 3 || [...camera, ...target].some(Number.isNaN)) return false
    const distance = Math.hypot(camera[0] - target[0], camera[1] - target[1], camera[2] - target[2])
    // Framed on the research speaker (-12,-5.4), from the visitor side of
    // her desk, far enough that desk + person fit above the dialogue card
    // in portrait; not inside the desk/floor surface Haris photographed.
    return Math.abs(target[0] + 12) < .6 && Math.abs(target[2] + 5.4) < .6 &&
      camera[2] > -4.2 && camera[1] >= 1.45 && distance >= 1.9 && distance <= 3.4
  }, { timeout: 30_000 }).toBe(true)
  const ids = (await canvas.getAttribute('data-characters'))?.split(',') ?? []
  expect(ids).toContain('research')
})

async function mockHumanProgram(page:import('@playwright/test').Page){
  // A guest must stop at the door. Keep all rendering, motion and lift
  // assertions below for an eligible learner with a scheduled human cohort.
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-learner', role: 'STUDENT' } } }))
  await page.route('**/api/campus/context', route=>route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-learner', 'STUDENT']) },json:{
    role:'STUDENT',name:'QA',programs:[{id:'qa',title:'برنامج تجريبي',state:'active',study:true,lectures:true,studyMode:'HUMAN_LECTURER'}],
    cards:[{desk:'lecturer',programId:'qa',label:'جدول الدراسة',title:'الدفعة الأولى',detail:'جدول معتمد',href:'/dashboard/program/qa'}],
  }}))
}

async function measureCampusStep(label:string,run:()=>Promise<void>){
  await test.step(label,async()=>{
    const started=Date.now()
    try{await run()}finally{console.log('CAMPUS_MOBILE',label,Date.now()-started,'ms')}
  })
}

async function visitActivityFloor(page:import('@playwright/test').Page){
  await mockHumanProgram(page)
  await page.goto('/campus', {waitUntil:'domcontentloaded'})
  const canvas = await expectCampusSceneReady(page)
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  await measureCampusStep('map to lecture room',async()=>{
    await tapScene(button('الخريطة'))
    await tapScene(button('الثاني · الأنشطة'))
    await tapScene(button('حدّد على الخريطة · قاعة المحاضرات'))
    await tapScene(button('تجوّل داخل القاعة'))
    await expect(canvas).toHaveAttribute('data-floor','2',{timeout:30000})
  })
  return {canvas,button}
}

test('phone renders the activity building, walks in the lecture room and returns by lift', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  test.setTimeout(420_000)
  await page.route('**/api/campus/today',route=>route.fulfill({status:503,json:{code:'TODAY_UNAVAILABLE'}}))
  const {canvas,button}=await visitActivityFloor(page)
  // Both the floor slab and merged structural walls must reach the renderer.
  await expect(canvas).toHaveAttribute('data-activity-building','rendered',{timeout:30000})
  await expect(canvas).toHaveAttribute('data-position','-12.00,-5.00')
  // The closed door at z=-2 must stay behind the camera.
  await expect.poll(async () => Number((await canvas.getAttribute('data-camera'))?.split(',')[2]), {timeout:30000}).toBeLessThan(-2.1)
  await canvas.focus()
  await page.keyboard.down('s')
  try {
    await expect(canvas).not.toHaveAttribute('data-position','-12.00,-5.00',{timeout:30000})
  } finally {
    await page.keyboard.up('s')
  }
  const floors=['الأرضي · البهو','الأول · الشؤون الأكاديمية','الثاني · الأنشطة']
  const panel=page.getByRole('dialog',{name:'المصعد · اختر الطابق'})
  await expect(page.getByRole('region',{name:'عليك اليوم'}).getByRole('alert')).toContainText('تعذّر التحقق')
  await reachable(page.getByRole('button',{name:/^المكتب المباشر/}))
  for (const [from,to] of [[2,1],[1,0],[0,1],[1,2]]) {
    await measureCampusStep('open lift on '+from,async()=>{
      await tapScene(button('المصعد ↕'))
      await expect(panel).toBeVisible()
      await expect(panel.getByRole('button',{name:floors[from]})).toBeDisabled()
    })
    await measureCampusStep('ride lift '+from+' to '+to,async()=>{
      await tapScene(panel.getByRole('button',{name:floors[to]}))
      await expect(panel).not.toBeVisible()
      await expect(canvas).toHaveAttribute('data-floor',String(to),{timeout:30000})
    })
  }
  await expect(canvas).toHaveAttribute('data-activity-building','rendered',{timeout:30000})
})


test('Today leaves office and lift tappable on the activity floor and cancellation restores focus', async ({ page }) => {
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  test.setTimeout(420_000)
  let available=false
  let resume!:()=>void
  const loading=new Promise<void>(resolve=>{resume=resolve})
  const deadline=new Date(Date.now()+3600000).toISOString()
  await page.route('**/api/campus/today',async route=>{
    if(!available)return route.fulfill({status:503,json:{code:'TODAY_UNAVAILABLE'}})
    await loading
    return route.fulfill({json:{
    accountId:'qa-learner',checkedAt:new Date().toISOString(),
    tasks:[{kind:'assignment',resourceId:'work-1',programId:'qa',programTitle:'برنامج تجريبي',title:'واجب القاعة',dueAt:deadline}],
    }})
  })
  const {canvas,button}=await visitActivityFloor(page)
  const office=page.getByRole('button',{name:/^المكتب المباشر/})
  const badge=page.getByRole('region',{name:'عليك اليوم'})
  const controls=async(stage:string)=>{
    for (const [width,height] of [[390,844],[320,568]]) {
      await measureCampusStep(stage+' controls at '+width,async()=>{
        await page.setViewportSize({width,height})
        await reachable(office)
        await reachable(button('المصعد ↕'))
      })
    }
  }
  await expect(badge.getByRole('alert')).toContainText('تعذّر التحقق')
  await controls('error')
  available=true
  await badge.getByRole('button',{name:'أعد المحاولة'}).tap()
  await expect(page.getByText('جارٍ التحقق…',{exact:true})).toBeVisible()
  await controls('loading')
  resume()
  const toggle=badge.getByRole('button',{name:/تسليم واجب قريب/}).first()
  await expect(toggle).toBeVisible()
  await controls('ready')
  await toggle.tap()
  await expect(badge.getByText(/واجب القاعة/)).toBeVisible()
  await controls('expanded')
  await badge.getByRole('button',{name:/واجب القاعة/}).tap()
  await badge.getByRole('button',{name:'أمشي بنفسي'}).tap()
  await button('إلغاء دليل المهمة').tap()
  await expect(canvas).toBeFocused()
  await expect(toggle).toBeVisible()
  await expect(page.locator('iframe[name=academy-campus-service]')).toHaveCount(0)
})

test('guest sees the lecture door without entering the activity floor', async ({page})=>{
  test.skip(!local && !process.env.E2E_BASE_URL, 'Choose an explicit preview URL or the isolated browser runner')
  test.setTimeout(240_000)
  await page.goto('/campus',{waitUntil:'domcontentloaded'})
  const canvas = await expectCampusSceneReady(page)
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  await tapScene(button('الخريطة'))
  await tapScene(button('الثاني · الأنشطة'))
  await expect(button('حدّد على الخريطة · قاعة المذاكرة')).toHaveCount(0)
  await tapScene(button('حدّد على الخريطة · قاعة المحاضرات'))
  await tapScene(button('تجوّل داخل القاعة'))
  const door = page.getByRole('dialog',{name:'دخول القاعة'})
  await expect(door).toBeVisible()
  await expect(door.getByRole('link')).toHaveAttribute('href','/apply')
  await expect(canvas).toHaveAttribute('data-floor','0')
})

test('the directory keeps Today tappable and rechecks a changed assignment before opening it',async({page})=>{
  const title='واجب المراجعة التجريبي'
  const program={id:'qa',title:'برنامج تجريبي',state:'active',study:true,studyMode:'AI_SELF_STUDY'}
  let due=Date.now()+3600000
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-learner', role: 'STUDENT' } } }))
  await page.route('**/api/campus/context',route=>route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-learner', 'STUDENT']) },json:{
    role:'STUDENT',name:'QA',programs:[program],cards:[],
  }}))
  await page.route('**/api/campus/today',route=>route.fulfill({json:{
    accountId:'qa-learner',checkedAt:new Date().toISOString(),
    tasks:[{kind:'assignment',resourceId:'work-1',programId:program.id,programTitle:program.title,title,dueAt:new Date(due).toISOString()}],
  }}))
  let opened=0
  await page.route('**/campus/work/qa/assignments?item=work-1',route=>{
    opened++
    return route.fulfill({contentType:'text/html',body:'<p>work-1</p>'})
  })
  await page.goto('/campus#directory',{waitUntil:'domcontentloaded'})
  const badge=page.getByRole('region',{name:'عليك اليوم'})
  const choose=async()=>{
    await badge.getByRole('button',{name:/تسليم واجب قريب/}).first().tap()
    await badge.getByRole('button',{name:new RegExp(title)}).tap()
  }
  await choose()
  due+=3600000
  await badge.getByRole('button',{name:'افتح من الدليل'}).tap()
  await expect(page.getByText(/تغيّرت المهمة أو انتهى موعدها/)).toBeVisible()
  expect(opened).toBe(0)
  await choose()
  await badge.getByRole('button',{name:'افتح من الدليل'}).tap()
  await expect(page.frameLocator('iframe[name=academy-campus-service]').getByText('work-1')).toBeVisible()
  expect(opened).toBe(1)
  await expect(page).toHaveURL(/campus#directory$/)
})


test('the supervisor Today badge opens only the rechecked appointment in the direct office', async ({ page }) => {
  const officeLine = 'a'.repeat(64)
  const title = 'موعد إشراف مؤكّد'
  const dueAt = new Date(Date.now() + 8 * 60_000).toISOString()
  const endsAt = new Date(Date.now() + 23 * 60_000).toISOString()
  let stillCurrent = true
  const officeActions: { action: string; id?: string }[] = []
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-supervisor', role: 'SUPERVISOR' } } }))
  await page.route('**/api/campus/context', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-supervisor', 'SUPERVISOR']) }, json: {
    role: 'SUPERVISOR', name: 'مشرف تجريبي', programs: [], cards: [],
  } }))
  await page.route('**/api/campus/today', route => route.fulfill({ json: {
    accountId: 'qa-supervisor', checkedAt: new Date().toISOString(),
    tasks: stillCurrent ? [{
      kind: 'meeting', scope: 'program', programId: 'qa', programTitle: 'برنامج تجريبي',
      resourceId: officeLine, title, dueAt, endsAt, joinOpensAt: dueAt,
    }] : [],
  } }))
  await page.route('**/api/campus/office', route => {
    const body = route.request().postDataJSON()
    officeActions.push({ action: body.action, id: body.id })
    return route.fulfill({ json: { me: 'qa-supervisor', staff: true, mode: 'available', counts: {}, cards: [] } })
  })
  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  const badge = page.getByRole('region', { name: 'عليك اليوم' })
  const choose = async () => {
    await badge.getByRole('button', { name: /لقاءك قريب/ }).first().tap()
    await badge.getByRole('button', { name: new RegExp(title) }).tap()
  }
  const office = page.getByRole('dialog', { name: 'المكتب المباشر' })

  await choose()
  stillCurrent = false
  await badge.getByRole('button', { name: 'افتح من الدليل' }).tap()
  await expect(page.getByText(/تغيّرت المهمة أو انتهى موعدها/)).toBeVisible()
  await expect(office).not.toBeVisible()
  expect(officeActions.some(action => action.id === officeLine)).toBe(false)

  stillCurrent = true
  await page.reload({ waitUntil: 'domcontentloaded' })
  await choose()
  await badge.getByRole('button', { name: 'افتح من الدليل' }).tap()
  await expect(office).toBeVisible()
  await expect.poll(() => officeActions.some(action => action.action === 'poll' && action.id === officeLine)).toBe(true)
  expect(officeActions.every(({ action }) => ['badge', 'poll', 'leave'].includes(action))).toBe(true)
})
