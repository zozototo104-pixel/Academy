import { expect, test } from '@playwright/test'
import { visits } from '../../src/lib/campus-intents'

const localJourney = process.env.BROWSER_JOURNEY_LOCAL === '1' && process.env.E2E_BASE_URL === 'https://127.0.0.1:3443'
test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: localJourney })

test('reception quick questions send once per explicit tap, never when merely navigating', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Reception fixtures require a loopback-only preview')
  }
  const requests: { desk: string; question: string; programId?: string }[] = []
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-student', role: 'STUDENT' } } }))
  await page.route('**/api/campus/context', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
    role: 'STUDENT', name: 'طالب تجريبي',
    programs: [{
      id: 'qa', title: 'برنامج تجريبي', state: 'waiting', study: false,
      studyMode: 'HUMAN_LECTURER', humanSupervisor: false,
    }], cards: [],
  } }))
  await page.route('**/api/campus/talk', route => {
    const request = route.request().postDataJSON()
    requests.push(request)
    return route.fulfill({ json: {
      source: 'records', desk: request.desk, answer: 'رد تجريبي رقم ' + requests.length,
    } })
  })
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  await expect(panel.getByRole('tab', { name: 'المحادثة' })).toBeVisible()
  expect(requests).toHaveLength(0)
  for (const [i, visit] of visits.entries()) {
    await panel.getByRole('tab', { name: 'خيارات الموظف' }).tap()
    await panel.getByRole('button', { name: visit.label, exact: true }).tap()
    await expect(panel.getByRole('tab', { name: 'المحادثة' })).toHaveAttribute('aria-selected', 'true')
    await expect(panel.getByRole('log').getByText('رد تجريبي رقم ' + (i + 1), { exact: true })).toBeVisible()
    expect(requests).toHaveLength(i + 1)
    expect(requests[i].question.trim()).not.toHaveLength(0)
    expect(requests[i].desk).not.toBe('reception')
    await panel.getByRole('tab', { name: 'خيارات الموظف' }).tap()
    await panel.getByRole('button', { name: 'خدمة أخرى من الاستقبال' }).tap()
    await expect(panel.getByRole('tab', { name: 'المحادثة' })).toBeVisible()
    expect(requests).toHaveLength(i + 1)
  }
})

test('conversation keeps attribution and separate AI explanation after follow-ups', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Conversation fixtures require a loopback-only preview')
  }
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-visitor', role: 'VISITOR' } } }))
  await page.route('**/api/campus/context', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-visitor', 'VISITOR']) }, json: {
    role: 'VISITOR', name: null, programs: [], cards: [],
  } }))
  const replies = [
    { source: 'records', intent: 'exam-records', answer: 'سجل الامتحان التجريبي' },
    { source: 'ai', intent: 'mode', answer: 'الحقائق التجريبية\n\nشرح إضافي\nمثال اصطناعي منفصل' },
    { source: 'records', intent: 'status', answer: 'رد السجل الثالث' },
    { answer: 'رد بدون مصدر' },
  ]
  let sent = 0
  const history: (string[] | undefined)[] = []
  await page.route('**/api/campus/talk', route => {
    history.push(route.request().postDataJSON().history)
    return route.fulfill({ json: { desk: 'reception', ...replies[sent++] } })
  })
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  const log = panel.getByRole('log')
  for (const [index, label] of ['سجل الامتحان التجريبي', 'مثال اصطناعي منفصل', 'رد السجل الثالث', 'رد بدون مصدر'].entries()) {
    await panel.getByRole('textbox', { name: 'سؤال للدليل' }).fill('سؤال تجريبي ' + (index + 1))
    await panel.getByRole('button', { name: 'إرسال', exact: true }).tap()
    await expect(log.getByText(label, { exact: index !== 1 })).toBeVisible()
  }
  for (const title of ['بمساعدة ذكاء المنصة', 'شرح إضافي']) {
    await expect(log.getByText(title, { exact: true })).toHaveCount(1)
  }
  await expect(log.getByText('تعذّر صياغة الذكاء الآن', { exact: true })).toHaveCount(2)
  expect(history).toEqual([undefined, undefined, ['سؤال تجريبي 2'], ['سؤال تجريبي 2']])
  expect(sent).toBe(4)
})
