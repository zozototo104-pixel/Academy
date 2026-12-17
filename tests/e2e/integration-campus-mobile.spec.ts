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
  await panel.getByRole('button', { name: 'اسأل', exact: true }).tap()
  await expect(panel.getByRole('button', { name: /زيارة .*مشرف/ })).toBeVisible()
  await reachable(panel.locator('a[href="/dashboard?tab=supervision"]').first())
  for (const [label, office, path] of [
    ['أسأل مشرفي', /مشرف/, '/dashboard?tab=supervision'],
    ['أحضر محاضرة', /محاضِ?ر/, '/dashboard?tab=lectures'],
  ] as const) {
    const visit = panel.getByRole('button', { name: label, exact: true })
    await reachable(visit)
    await visit.tap()
    await expect(panel.getByRole('heading', { name: office }).first()).toBeVisible()
    const ask = panel.getByRole('button', { name: 'اسأل', exact: true })
    await reachable(ask)
    await ask.tap()
    await reachable(panel.locator('a[href="' + path + '"]').first())
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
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
