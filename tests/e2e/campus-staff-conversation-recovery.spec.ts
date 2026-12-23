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

test('explicit financial and exam clarifications do not look like failed replies or replace the last resolved topic', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Campus clarification fixtures require a loopback preview')
  }
  const origin = new URL(baseURL).origin
  const requests: { question: string; previous?: string; history?: string[] }[] = []
  const financialClarification = 'تقصد مبلغ فاتورة، ولا المتبقي من خطة الرسوم؟'
  const examClarification = 'حدّد اسم الامتحان المقصود'
  const providerFailure = 'تعذّر رد الذكاء مؤقتًا'
  let recoveryAttempts = 0
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { user: { id: 'qa-student', role: 'STUDENT' } } })
    }
    if (url.pathname === '/api/campus/context') {
      return route.fulfill({ json: {
        role: 'STUDENT', name: 'طالب اصطناعي', cards: [],
        programs: [{ id: 'qa-one', title: 'برنامج تجريبي' }],
      } })
    }
    if (url.pathname === '/api/campus/talk' && request.method() === 'POST') {
      const payload = request.postDataJSON()
      requests.push(payload)
      const base = { desk: payload.desk, intent: 'unknown', actions: [] }
      if (payload.question === 'قديش؟') {
        return route.fulfill({ json: { ...base, source: 'records', outcome: 'clarify', answer: financialClarification } })
      }
      if (payload.question === 'والثاني؟') {
        return route.fulfill({ json: { ...base, intent: 'attempts', source: 'records', outcome: 'clarify', answer: examClarification } })
      }
      if (payload.question === 'ما المطلوب اليوم؟') {
        recoveryAttempts++
        if (recoveryAttempts === 1) return route.fulfill({ status: 503, json: { error: 'تعذّر الوصول مؤقتًا' } })
        if (recoveryAttempts === 2) return route.fulfill({ json: { ...base, source: 'records', answer: providerFailure } })
      }
      return route.fulfill({ json: { ...base, source: 'ai', answer: 'نتيجة اصطناعية' } })
    }
    if (url.pathname === '/api/campus/presence') return route.fulfill({ json: { ok: true } })
    if (url.pathname.startsWith('/api/')) return route.abort()
    return route.continue()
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
  await panel.getByRole('tab', { name: 'المحادثة' }).click()
  const field = panel.getByRole('textbox', { name: 'سؤال للدليل' })
  const retry = panel.getByRole('button', { name: 'أعد محاولة نفس السؤال' })
  const failureBadge = panel.getByText(/تعذّر صياغة الذكاء الآن/)
  const send = async (question: string) => {
    await field.fill(question)
    await panel.getByRole('button', { name: 'إرسال', exact: true }).click()
  }
  await send('ما مواعيد محاضراتي؟')
  await expect(panel.getByText('نتيجة اصطناعية')).toBeVisible()
  for (const [question, answer] of [['قديش؟', financialClarification], ['والثاني؟', examClarification]]) {
    await send(question)
    await expect(panel.getByText(answer, { exact: true })).toBeVisible()
    await expect(field).toHaveValue('')
    await expect(retry).toHaveCount(0)
    await expect(failureBadge).toHaveCount(0)
  }
  await expect(panel.getByText(financialClarification, { exact: true })).toBeVisible()
  await send('ما المطلوب اليوم؟')
  await expect(panel.getByText('تعذّر الوصول مؤقتًا')).toBeVisible()
  await expect(field).toHaveValue('ما المطلوب اليوم؟')
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(panel.getByText(providerFailure)).toBeVisible()
  await expect(failureBadge).toBeVisible()
  await expect(field).toHaveValue('ما المطلوب اليوم؟')
  await retry.click()
  await expect(field).toHaveValue('')
  expect(requests.slice(1).every(item => item.previous === 'ما مواعيد محاضراتي؟' &&
    item.history?.length === 1 && item.history[0] === item.previous)).toBe(true)
})

test('campus exam record opens only by explicit choice and resets without touching progress', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Campus exam fixtures require an explicit loopback URL')
  }
  const origin = new URL(baseURL).origin
  const programId = 'qa-exam-disclosure'
  const examTitles = ['الامتحان الأول التجريبي', 'الامتحان الثاني التجريبي', 'الامتحان الثالث التجريبي']
  const progressReads: string[] = []
  const examReads: string[] = []
  const writes: string[] = []
  const replies: Record<string, { intent: string; answer: string }> = {
    'الثاني ليش مقفل؟': { intent: 'attempts', answer: 'الامتحان الثاني التجريبي مغلق' },
    'والثالث؟': { intent: 'attempts', answer: 'حدّد اسم الامتحان المقصود' },
    'وين وصلت بدراستي؟': { intent: 'progress', answer: 'هذا تقدّمك الدراسي' },
  }
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/campus/talk' && request.method() === 'POST') {
      const { question } = request.postDataJSON()
      const reply = replies[question]
      if (!reply) return route.fulfill({ status: 400, json: { error: 'Unexpected fixture question' } })
      return route.fulfill({ json: { ...reply, desk: 'reception', source: 'ai', actions: [] } })
    }
    if (url.pathname === '/api/campus/presence' && request.method() === 'POST') {
      return route.fulfill({ json: { ok: true } })
    }
    if (request.method() !== 'GET') {
      if (/\/(?:exam[^/]*|program-exam|comprehensive-exams|progress|reopen-appeals)(?:\/|$)/.test(url.pathname)) {
        writes.push(url.pathname)
      }
      return route.abort()
    }
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { user: { id: 'qa-student', role: 'STUDENT' } } })
    }
    if (url.pathname === '/api/campus/context') {
      return route.fulfill({ json: {
        role: 'STUDENT', name: 'طالب اصطناعي', cards: [],
        programs: [{ id: programId, title: 'برنامج تجريبي', supervisor: null, state: 'active', study: true }],
      } })
    }
    if (url.pathname === '/api/progress') {
      const exam = url.searchParams.get('examSummary') === '1'
      const reads = exam ? examReads : progressReads
      reads.push(url.pathname + url.search)
      return route.fulfill({ json: {
        program: { id: programId, titleAr: 'برنامج تجريبي' },
        progress: 43, units: [],
        semesterExams: exam ? examTitles.map((title, i) => ({ id: 'mock-' + i, title, semester: i + 1 })) : [],
      } })
    }
    if (url.pathname === '/api/program-exam/appeal') {
      examReads.push(url.pathname + url.search)
      return route.fulfill({ json: { attempts: [] } })
    }
    if (url.pathname === '/api/reopen-appeals') {
      examReads.push(url.pathname + url.search)
      return route.fulfill({ json: { appeals: [] } })
    }
    return route.fulfill({ status: 404, json: {} })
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
  const field = panel.getByRole('textbox', { name: 'سؤال للدليل' })
  const send = async (question: string) => {
    await field.fill(question)
    await panel.getByRole('button', { name: 'إرسال', exact: true }).click()
  }
  const show = panel.getByRole('button', { name: 'عرض سجل الامتحانات والالتماسات الكامل' })
  const hide = panel.getByRole('button', { name: 'إخفاء سجل الامتحانات والالتماسات' })
  const record = panel.getByText('من سجل البرنامج', { exact: true })

  await send('الثاني ليش مقفل؟')
  await expect(panel.getByText('الامتحان الثاني التجريبي مغلق', { exact: true })).toBeVisible()
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(panel.getByText(/الامتحان الأول التجريبي|الامتحان الثالث التجريبي/)).toHaveCount(0)
  await expect(record).toHaveCount(0)
  expect(examReads).toEqual([])

  await show.click()
  for (const title of examTitles) {
    await expect(panel.getByText(title + ' · راجع تفاصيل الامتحان في البرنامج', { exact: true })).toBeVisible()
  }
  const expectedExamReads = [
    '/api/program-exam/appeal?programId=' + programId,
    '/api/progress?programId=' + programId + '&examSummary=1',
    '/api/reopen-appeals?view=status',
  ].sort()
  expect([...new Set(examReads)].sort()).toEqual(expectedExamReads)
  const afterFirstOpen = examReads.length
  await hide.click()
  await expect(record).toHaveCount(0)

  await show.click()
  await expect(panel.getByText(examTitles[0] + ' · راجع تفاصيل الامتحان في البرنامج', { exact: true })).toBeVisible()
  expect([...new Set(examReads.slice(afterFirstOpen))].sort()).toEqual(expectedExamReads)
  const afterSecondOpen = examReads.length
  await send('والثالث؟')
  await expect(panel.getByText('حدّد اسم الامتحان المقصود', { exact: true })).toBeVisible()
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(record).toHaveCount(0)
  expect(examReads).toHaveLength(afterSecondOpen)

  await send('وين وصلت بدراستي؟')
  // Progress also renders in the staff-options tab; scope to the conversation
  // tab so the assertion stays strict instead of matching both copies.
  await expect(
    panel.getByRole('tabpanel', { name: 'المحادثة' }).getByText('نسبة التقدّم المسجّلة 43٪', { exact: true }),
  ).toBeVisible()
  expect([...new Set(progressReads)]).toEqual(['/api/progress?programId=' + programId])
  expect(examReads).toHaveLength(afterSecondOpen)
  expect(writes).toEqual([])
})
