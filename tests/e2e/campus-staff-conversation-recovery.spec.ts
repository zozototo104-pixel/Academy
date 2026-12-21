import { expect, test } from '@playwright/test'

const localJourney = process.env.BROWSER_JOURNEY_LOCAL === '1' && process.env.E2E_BASE_URL === 'https://127.0.0.1:3443'
test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: localJourney })

test('campus retry keeps the question and does not adopt a failed turn or another program as context', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Campus conversation fixtures require a loopback preview')
  }
  const requests: { question: string; programId?: string; previous?: string; history?: string[] }[] = []
  await page.route('**/api/campus/context*', route => route.fulfill({ json: {
    role: 'STUDENT', name: 'طالب اصطناعي', cards: [],
    programs: [{ id: 'qa-a', title: 'البرنامج أ' }, { id: 'qa-b', title: 'البرنامج ب' }],
  } }))
  await page.route('**/api/campus/talk', route => {
    const request = route.request().postDataJSON()
    requests.push(request)
    if (requests.length === 2) return route.fulfill({ status: 503, json: { error: 'تعذّر الوصول مؤقتًا' } })
    if (requests.length === 3) return route.fulfill({ json: { desk: request.desk, source: 'records', answer: 'تعذّر رد الذكاء مؤقتًا' } })
    return route.fulfill({ json: { desk: request.desk, source: 'ai', answer: 'رد اصطناعي ' + requests.length } })
  })
  await page.addInitScript(() => {
    const canvas = HTMLCanvasElement.prototype
    canvas.getContext = new Proxy(canvas.getContext, {
      apply(target, self, args) {
        return /webgl/i.test(args[0]) ? null : Reflect.apply(target, self, args)
      },
    })
  })
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  const options = panel.getByRole('tab', { name: 'خيارات الموظف' })
  const chat = panel.getByRole('tab', { name: 'المحادثة' })
  const select = async (id: string) => {
    await options.click()
    await panel.getByRole('combobox', { name: 'اختر البرنامج' }).selectOption(id)
    await chat.click()
  }
  await select('qa-a')
  const field = panel.getByRole('textbox', { name: 'سؤال للدليل' })
  const send = async (question: string) => {
    await field.fill(question)
    await panel.getByRole('button', { name: 'إرسال', exact: true }).click()
  }
  await send('امتحاناتي')
  await expect(panel.getByText('رد اصطناعي 1')).toBeVisible()
  await send('كم محاولة بقيت؟')
  const retry = panel.getByRole('button', { name: 'أعد محاولة نفس السؤال' })
  await expect(retry).toBeVisible()
  await expect(field).toHaveValue('كم محاولة بقيت؟')
  await retry.click()
  await expect(panel.getByText('تعذّر رد الذكاء مؤقتًا')).toBeVisible()
  await expect(field).toHaveValue('كم محاولة بقيت؟')
  await retry.click()
  await expect(panel.getByText('رد اصطناعي 4')).toBeVisible()
  await expect(field).toHaveValue('')
  expect(requests.slice(1, 4).map(request => [request.question, request.programId, request.previous]))
    .toEqual(Array.from({ length: 3 }, () => ['كم محاولة بقيت؟', 'qa-a', 'امتحاناتي']))

  for (const [index, question] of ['الثاني ليش مقفل؟', 'طيب بقدر أقدم التماس؟', 'ما بدي فواتير، شو علي واجبات؟',
    'ارجع للامتحان الأول', 'امتى موعده؟', 'وإيش المطلوب قبل الامتحان؟', 'مين مشرف البرنامج؟',
    'الدكتور رد علي؟', 'شو أعمل هسا؟', 'احكيلي عن المحاضرات وبعدين ارجع للامتحانات'].entries()) {
    await send(question)
    await expect(panel.getByText('رد اصطناعي ' + (5 + index), { exact: true })).toBeVisible()
  }
  const history = requests.at(-1)?.history
  expect(history).toHaveLength(10)
  expect(history?.filter(question=>question==='كم محاولة بقيت؟')).toHaveLength(1)
  expect(history?.[0]).toBe('كم محاولة بقيت؟')
  expect(history?.at(-1)).toBe('شو أعمل هسا؟')
  await select('qa-b')
  await send('ليش الثاني مقفل؟')
  await expect(panel.getByText('رد اصطناعي 15', { exact: true })).toBeVisible()
  expect(requests.at(-1)).toMatchObject({ question: 'ليش الثاني مقفل؟', programId: 'qa-b' })
  expect(requests.at(-1)?.previous).toBeUndefined()
  expect(requests.at(-1)?.history).toBeUndefined()
})
