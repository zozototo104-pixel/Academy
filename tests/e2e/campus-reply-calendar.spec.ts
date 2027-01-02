import { expect, test } from '@playwright/test'

test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
  ignoreHTTPSErrors: process.env.E2E_BASE_URL === 'https://127.0.0.1:3443' })

test('a calendar supplements the employee reply and never hides a read failure', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Calendar fixtures require a loopback-only preview')
  }
  const row = { kind: 'دعوة شخصية', detail: 'موعد تجريبي', label: 'تفاصيل اللقاء',
    startsAt: '2032-10-01T09:00:00Z', href: '/campus/meeting/claimed/fixture' }
  const replies = [
    { source: 'ai', answer: 'لديك دعوة واحدة لهذا الأسبوع' },
    { source: 'records', answer: 'تعذّر تحديث الدعوات الآن' },
  ]
  let sent = 0
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-visitor', role: 'VISITOR' } } }))
  await page.route('**/api/campus/context', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-visitor', 'VISITOR']) }, json: {
    role: 'VISITOR', name: null, programs: [], cards: [], personalMeetings: [row],
  } }))
  await page.route('**/api/campus/talk', route => route.fulfill({ json: {
    desk: 'lecturer', intent: 'personal-meetings', schedule: [row], ...replies[sent++],
  } }))
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  const log = panel.getByRole('log')
  for (const [index, reply] of replies.entries()) {
    await panel.getByRole('textbox', { name: 'سؤال للدليل' }).fill('متى لقائي؟ ' + index)
    await panel.getByRole('button', { name: 'إرسال', exact: true }).tap()
    await expect(log.getByRole('region', { name: 'مواعيدي' })).toBeVisible()
    await expect(log.getByText(reply.answer, { exact: true })).toBeVisible()
    expect(sent).toBe(index + 1)
  }
})

test('initial pageshow preserves a draft, returning from the page cache clears it', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Calendar fixtures require a loopback-only preview')
  }
  let reads = 0
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-visitor', role: 'VISITOR' } } }))
  await page.route('**/api/campus/context', route => {
    reads++
    return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-visitor', 'VISITOR']) }, json: { role: 'VISITOR', name: null, programs: [], cards: [] } })
  })
  await page.goto('/campus#desk=reception')
  const input = page.getByRole('textbox', { name: 'سؤال للدليل' })
  const draft = 'موعدي الخاص'
  await input.fill(draft)
  const before = reads
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })))
  await page.getByRole('button', { name: 'إرسال', exact: true }).waitFor()
  await expect(input).toHaveValue(draft)
  expect(reads).toBe(before)
  const nextRead = page.waitForResponse('**/api/campus/context')
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await nextRead
  await expect(input).toHaveValue('')
  expect(reads).toBe(before + 1)
})
