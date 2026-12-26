import { expect, test } from '@playwright/test'

const localJourney = process.env.BROWSER_JOURNEY_LOCAL === '1' && process.env.E2E_BASE_URL === 'https://127.0.0.1:3443'
test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: localJourney })

test('campus retry keeps the question and does not adopt a failed turn or another program as context', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Campus conversation fixtures require a loopback preview')
  }
  const requests: { question: string; programId?: string; previous?: string; history?: string[] }[] = []
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-student', role: 'STUDENT' } } }))
  await page.route('**/api/campus/context*', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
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

test('explicit financial and exam clarifications clear old context without making the reply retryable', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Campus clarification fixtures require a loopback preview')
  }
  const origin = new URL(baseURL).origin
  const requests: { question: string; previous?: string; history?: string[]; followUpContext?: string }[] = []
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
      return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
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
  expect(requests[1]).toMatchObject({question:'قديش؟',previous:'ما مواعيد محاضراتي؟',history:['ما مواعيد محاضراتي؟']})
  expect(requests[2]?.question).toBe('والثاني؟')
  for (const request of requests.slice(2)) {
    expect(request.followUpContext).toBe('ambiguous')
    expect(request.previous).toBeUndefined()
    expect(request.history).toBeUndefined()
  }
})

test.describe('indexed Campus finance follow-up', () => {
  test.use({ serviceWorkers: 'block' })

  for (const opening of ['قديش مبلغ فاتورتي؟', 'قديش مبلغ فاتورتي، لو تكرمت؟']) {
    test('uses a fresh read for one verified subject and drops it when scope changes: ' + opening, async ({ page, baseURL }) => {
      if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL))
        throw Error('Campus finance fixtures require a loopback preview')
      const origin = new URL(baseURL).origin
      const requests: { question: string; programId?: string; previous?: string; history?: string[]; followUpContext?: string }[] = []
      const reads: { programme: string; cents: number }[] = []
      const follow = 'طيب قديش؟'
      const compound = 'قديش فاتورتي وشو صار بقبولي؟'
      const denied = 'اقرأ فاتورة طالب غيري'
      const clarify = 'حدد السجل الذي تقصده'
      let cents = 11100
      const financePart = () => {
        reads.push({ programme: 'qa-a', cents })
        return { index: 1, outcome: 'answer', answer: 'الفاتورة الاصطناعية: ' + (cents / 100).toFixed(2) }
      }

      await page.route('**/*', route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: {id:'qa-student', role:'STUDENT'} } })
        if (url.pathname === '/api/campus/context') return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
          role:'STUDENT', name:'طالب اصطناعي', cards:[],
          programs:[{id:'qa-a', title:'البرنامج أ'}, {id:'qa-b', title:'البرنامج ب'}],
        } })
        if (url.pathname === '/api/campus/presence') return route.fulfill({json:{ok:true}})
        if (url.pathname !== '/api/campus/talk' || request.method() !== 'POST') return route.abort()
        const payload = request.postDataJSON() as (typeof requests)[number] & { desk: string }
        requests.push(payload)
        const base = {desk:payload.desk, source:'records', intent:'unknown', actions:[]}
        if (payload.question === denied) {
          return route.fulfill({ status:403, json:{error:'غير مصرح من الحساب الاصطناعي'} })
        }
        if (payload.question === compound) {
          const parts = [financePart(), {index:2, outcome:'answer', answer:'القبول الاصطناعي قيد المراجعة'}]
          return route.fulfill({json:{...base, outcome:'answer', answer:parts.map(p=>p.answer).join('\n'), parts, contextAmbiguous:true}})
        }
        if (payload.programId === 'qa-a' && (payload.question === opening ||
            (payload.question === follow && payload.previous === opening && !payload.followUpContext))) {
          const part = financePart()
          return route.fulfill({json:{...base, outcome:'answer',answer:part.answer,parts:[part],contextAmbiguous:false}})
        }
        return route.fulfill({json:{...base, outcome:'clarify',answer:clarify}})
      })

      await page.addInitScript(() => {
        const canvas = HTMLCanvasElement.prototype
        canvas.getContext = new Proxy(canvas.getContext, {
          apply(target, self, args) {
            return /webgl/i.test(args[0]) ? null : Reflect.apply(target, self, args)
          },
        })
      })
      await page.goto('/campus#desk=reception', { waitUntil:'domcontentloaded' })
      const panel = page.getByRole('region', {name:/^حوار /})
      const select = async (id: string) => {
        await panel.getByRole('tab', {name:'خيارات الموظف'}).click()
        await panel.getByRole('combobox', {name:'اختر البرنامج'}).selectOption(id)
        await panel.getByRole('tab', {name:'المحادثة'}).click()
      }
      const ask = async (question: string, answer: string) => {
        const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/campus/talk' &&
          response.request().postDataJSON()?.question === question)
        await panel.getByRole('textbox', {name:'سؤال للدليل'}).fill(question)
        const send = panel.getByRole('button', {name:'إرسال', exact:true})
        await send.click()
        await sent
        await expect(panel.getByRole('log').getByText(answer).last()).toBeVisible()
        await expect(panel.getByText('جارٍ تجهيز الرد…', {exact:true})).toHaveCount(0)
      }
      const confirmed = (amount: string) => 'الفاتورة الاصطناعية: ' + amount
      const expectNoInheritance = () => {
        expect(requests.at(-1)?.previous).toBeUndefined()
        expect(requests.at(-1)?.history).toBeUndefined()
      }

      await select('qa-a')
      await ask(opening, confirmed('111.00'))
      cents = 22700
      await ask(follow, confirmed('227.00'))
      expect(requests.at(-1)).toMatchObject({question:follow,programId:'qa-a',previous:opening,history:[opening]})
      cents = 23100
      await ask(follow, confirmed('231.00'))
      expect(requests.at(-1)).toMatchObject({question:follow,programId:'qa-a',previous:opening,history:[opening]})
      expect(reads).toEqual([{programme:'qa-a',cents:11100},{programme:'qa-a',cents:22700},{programme:'qa-a',cents:23100}])

      await ask(compound, 'القبول الاصطناعي قيد المراجعة')
      await ask(follow, clarify)
      expectNoInheritance()
      expect(requests.at(-1)?.followUpContext).toBe('ambiguous')
      expect(reads).toHaveLength(4)

      cents = 34800
      await ask(opening, confirmed('348.00'))
      await ask(denied, 'غير مصرح من الحساب الاصطناعي')
      await ask(follow, clarify)
      expectNoInheritance()
      expect(requests.at(-1)?.followUpContext).toBe('ambiguous')
      expect(reads).toHaveLength(5)

      cents = 46600
      await ask(opening, confirmed('466.00'))
      await select('qa-b')
      await ask(follow, clarify)
      expect(requests.at(-1)?.programId).toBe('qa-b')
      expectNoInheritance()
      expect(reads).toHaveLength(6)
    })
  }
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
      return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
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

test('the academic record action opens the exact selected scope inside campus', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL))
    throw new Error('Campus transcript fixtures require a loopback preview')
  const href = '/dashboard?tab=transcript&programId=qa-a'
  const opened: string[] = []
  const origin = new URL(baseURL).origin
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.abort()
    return route.continue()
  })
  await page.route('**/api/auth/me', route => route.fulfill({ json: {user:{id:'qa-student',role:'STUDENT'}} }))
  await page.route('**/api/campus/presence', route => route.fulfill({ json: {ok:true} }))
  await page.route('**/api/campus/context*', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
    role: 'STUDENT', name: 'طالب اصطناعي', cards: [],
    programs: [{ id: 'qa-a', title: 'البرنامج أ' }, { id: 'qa-b', title: 'البرنامج ب' }],
  } }))
  await page.route('**/api/campus/talk', route => route.fulfill({ json: {
    desk: 'reception', source: 'records', outcome: 'answer', answer: 'سجل اختبار مصطنع',
    actions: [{ label: 'فتح السجل الأكاديمي داخل المقر', href }],
  } }))
  await page.route('**/dashboard?*', route => {
    const url = new URL(route.request().url())
    if (url.pathname !== '/dashboard' || url.searchParams.get('tab') !== 'transcript') return route.continue()
    opened.push(url.pathname + url.search)
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>سجل اختباري</title>' })
  })
  await page.addInitScript(() => {
    const canvas = HTMLCanvasElement.prototype
    canvas.getContext = new Proxy(canvas.getContext, {
      apply(target, self, args) { return /webgl/i.test(args[0]) ? null : Reflect.apply(target, self, args) },
    })
  })
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  await panel.getByRole('tab', { name: 'خيارات الموظف' }).click()
  await panel.getByRole('combobox', { name: 'اختر البرنامج' }).selectOption('qa-a')
  await panel.getByRole('tab', { name: 'المحادثة' }).click()
  await panel.getByRole('textbox', { name: 'سؤال للدليل' }).fill('وين سجلي الأكاديمي؟')
  await panel.getByRole('button', { name: 'إرسال', exact: true }).click()
  const action = panel.getByRole('link', { name: 'فتح السجل الأكاديمي داخل المقر' })
  await expect(action).toHaveAttribute('href', href)
  expect(opened).toEqual([])
  await action.click()
  const dialog = page.getByRole('dialog', { name: 'فتح السجل الأكاديمي داخل المقر' })
  await expect(dialog.locator('iframe')).toHaveAttribute('src', href)
  await expect.poll(() => opened).toEqual([href])
  expect(new URL(page.url()).pathname).toBe('/campus')
})

test.describe('isolated transcript routing', () => {
  // Keep the loopback API fixtures in control of this real dashboard iframe.
  // A PWA worker can claim the frame on WebKit and bypass Playwright's routed
  // responses, mixing synthetic session state with real unauthenticated HTTP.
  test.use({ serviceWorkers: 'block' })

test('the real academic record renders only the selected programme after reopening inside campus', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL))
    throw new Error('Campus transcript fixtures require a loopback preview')
  const origin = new URL(baseURL).origin
  const label = 'فتح السجل الأكاديمي داخل المقر'
  const titleA = 'سجل مصطنع فريد للبرنامج أ'
  const titleB = 'سجل مصطنع فريد للبرنامج ب'
  const programs = [
    { id: 'qa-a', title: 'البرنامج أ', state: 'active', study: true },
    { id: 'qa-b', title: 'البرنامج ب', state: 'active', study: true },
  ]
  const student = { id: 'qa-student', role: 'STUDENT', name: 'طالب اصطناعي', emailVerified: true }
  const tabHref = (id: string) => '/dashboard?tab=transcript&programId=' + id + '&enrollmentId=enrollment-' + id
  const reads: string[] = []
  const pdfReads:string[]=[]
  const questions: string[] = []
  let recordUnavailable=false,oldEnrollmentRemoved=false,pdfMode:'missing'|'network'|'success'='missing'
  const {jsPDF}=await import('jspdf')
  const fixturePdf=new jsPDF();fixturePdf.text('Synthetic scoped transcript',10,10)
  const pdfBytes=Buffer.from(fixturePdf.output('arraybuffer'))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) return route.abort()
    // Exercise the real dashboard and TranscriptTab, not a stub HTML page.
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/campus/talk' && request.method() === 'POST') {
      const { programId } = request.postDataJSON() as { programId?: string }
      if (programId !== 'qa-a' && programId !== 'qa-b') return route.fulfill({ status: 400, json: {} })
      questions.push(programId)
      if(recordUnavailable)return route.fulfill({json:{desk:'reception',source:'records',outcome:'unavailable',answer:'تعذّرت قراءة السجل الأكاديمي الآن.',actions:[]}})
      return route.fulfill({ json: {
        desk: 'reception', source: 'records', outcome: 'answer', answer: 'هذا كشف البرنامج المختار.',
        actions: [{ label, href: tabHref(programId) }],
      } })
    }
    if (url.pathname === '/api/campus/presence' && request.method() === 'POST')
      return route.fulfill({ json: { ok: true } })
    if (request.method() !== 'GET') return route.abort()
    switch (url.pathname) {
      case '/api/auth/me': return route.fulfill({ json: { user: student } })
      case '/api/campus/context': return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
        role: 'STUDENT', name: student.name, cards: [], programs,
      } })
      case '/api/programs': return route.fulfill({ json: { programs: [] } })
      case '/api/my/enrollments': return route.fulfill({ json: {
        enrollments: programs.map(p => ({ id: 'enrollment-' + p.id, programId: p.id, status: 'ACTIVE' })),
      } })
      case '/api/chat': return route.fulfill({ json: { messages: [] } })
      case '/api/my/micro-credentials': return route.fulfill({ json: { earned: [], available: [] } })
      case '/api/service-deliverables': return route.fulfill({ json: { deliverables: [] } })
      case '/api/notifications': return route.fulfill({ json: { notifications: [], unread: 0, total: 0 } })
      case '/api/pdf/transcript': {
        pdfReads.push(url.search)
        const valid=url.search==='?programId=qa-b&enrollmentId=enrollment-qa-b'
        if(!valid)return route.fulfill({status:400,json:{error:'السجل غير موجود'}})
        if(pdfMode==='network')return route.abort('failed')
        if(pdfMode==='success'&&!oldEnrollmentRemoved)return route.fulfill({status:200,contentType:'application/pdf',body:pdfBytes})
        return route.fulfill({status:404,json:{error:'السجل غير موجود'}})
      }
      case '/api/transcript': {
        const ids = url.searchParams.getAll('programId')
        const enrollmentIds = url.searchParams.getAll('enrollmentId')
        reads.push(url.search)
        if (ids.length !== 1 || !['qa-a', 'qa-b'].includes(ids[0]) || enrollmentIds.length!==1 || enrollmentIds[0]!=='enrollment-'+ids[0])
          return route.fulfill({ status: 400, json: { error: 'A single programme is required by this fixture' } })
        if(oldEnrollmentRemoved&&ids[0]==='qa-b')return route.fulfill({status:404,json:{error:'السجل غير موجود'}})
        const title = ids[0] === 'qa-a' ? titleA : titleB
        return route.fulfill({ json: {
          student, summary: { programsCount: 1 },
          programs: [ids[0]==='qa-a'?{id:ids[0],programId:ids[0],enrollmentId:enrollmentIds[0],title,status:'ACTIVE',gradeStatus:'recorded',gradebook:{score:0},finalScore:0}:{id:ids[0],programId:ids[0],enrollmentId:enrollmentIds[0],title,status:'ACTIVE',gradeStatus:'unavailable',gradebook:{score:null},finalScore:null}],
        } })
      }
      default: return route.abort()
    }
  })
  await page.addInitScript(() => {
    const canvas = HTMLCanvasElement.prototype
    canvas.getContext = new Proxy(canvas.getContext, {
      apply(target, self, args) { return /webgl/i.test(args[0]) ? null : Reflect.apply(target, self, args) },
    })
  })
  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const panel = page.getByRole('region', { name: /^حوار / })
  const action = panel.getByRole('link', { name: label, exact: true })
  const dialog = page.getByRole('dialog', { name: label, exact: true })
  const askForProgramme = async (id: string,available=true) => {
    await panel.getByRole('tab', { name: 'خيارات الموظف' }).click()
    await panel.getByRole('combobox', { name: 'اختر البرنامج' }).selectOption(id)
    await panel.getByRole('tab', { name: 'المحادثة' }).click()
    await panel.getByRole('textbox', { name: 'سؤال للدليل' }).fill('وين سجلي الأكاديمي؟')
    await panel.getByRole('button', { name: 'إرسال', exact: true }).click()
    if(available)await expect(action).toHaveAttribute('href', tabHref(id))
    else await expect(panel.getByText('تعذّرت قراءة السجل الأكاديمي الآن.',{exact:true})).toBeVisible()
    await expect(dialog).toHaveCount(0)
  }
  const show = async (id: string, title: string, excluded: string, grade: string) => {
    const before = reads.length
    await action.click()
    await expect(dialog.locator('iframe')).toHaveAttribute('src', tabHref(id))
    const record = dialog.frameLocator('iframe')
    await expect(record.getByRole('heading', { name: 'السجل الأكاديمي', exact: true })).toBeVisible()
    await expect(record.getByText(title, { exact: true })).toBeVisible()
    await expect(record.getByText(excluded, { exact: true })).toHaveCount(0)
    await expect(record.getByText('الدرجة النهائية: ' + grade, { exact: true })).toBeVisible()
    if(id==='qa-b'){
      await expect(record.getByText('الدرجة النهائية: 93%',{exact:true})).toHaveCount(0)
      await expect(record.getByText('الدرجة النهائية: قيد الاكتمال',{exact:true})).toHaveCount(0)
      // After rendering the owned row, its enrollment is replaced. PDF
      // must still request that exact pair and surface the 404, with no
      // second request for some replacement or broader program.
      oldEnrollmentRemoved=true
      const pdfResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/pdf/transcript')
      await record.getByRole('button',{name:'PDF',exact:true}).click()
      expect((await pdfResponse).status()).toBe(404)
      const alert=record.getByRole('alert').filter({hasText:'تعذر فتح PDF السجل الأكاديمي'})
      await expect(alert).toBeVisible()
      await expect(alert.getByText('السجل غير موجود',{exact:true})).toBeVisible()
      const button=record.getByRole('button',{name:'PDF',exact:true})
      await expect(button).toBeEnabled()
      expect(pdfReads).toEqual(['?programId=qa-b&enrollmentId=enrollment-qa-b'])
      // Simulate a blocked popup and observe the existing download fallback
      // in the frame, without launching an external PDF viewer in CI.
      await record.locator('body').evaluate(()=>{
        window.open=()=>null
        document.addEventListener('click',event=>{
          const anchor=event.target
          if(anchor instanceof HTMLAnchorElement&&anchor.download){
            document.body.dataset.qaPdfDownload=anchor.download
            document.body.dataset.qaPdfBlob=anchor.href
            event.preventDefault()
          }
        })
      })
      pdfMode='network'
      await button.click()
      await expect(alert).toBeVisible()
      await expect(button).toBeEnabled()
      expect(pdfReads).toEqual(Array(2).fill('?programId=qa-b&enrollmentId=enrollment-qa-b'))
      pdfMode='success'
      oldEnrollmentRemoved=false
      const successfulPdf=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/pdf/transcript'&&r.status()===200)
      await button.click()
      expect((await successfulPdf).headers()['content-type']).toContain('application/pdf')
      await expect(record.locator('body')).toHaveAttribute('data-qa-pdf-download','AACT-TRANSCRIPT-enrollment-qa-b.pdf')
      await expect(record.locator('body')).toHaveAttribute('data-qa-pdf-blob',/^blob:/)
      await expect(alert).toHaveCount(0)
      await expect(button).toBeEnabled()
      expect(pdfReads).toEqual(Array(3).fill('?programId=qa-b&enrollmentId=enrollment-qa-b'))
      pdfMode='missing'
      oldEnrollmentRemoved=false
    }
    expect([...new Set(reads.slice(before))]).toEqual(['?programId=' + id + '&enrollmentId=enrollment-' + id])
    expect(new URL(page.url()).pathname).toBe('/campus')
    await dialog.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
    await expect(dialog).toHaveCount(0)
  }
  await askForProgramme('qa-a')
  expect(reads).toEqual([])
  await show('qa-a', titleA, titleB, '0%')
  const afterFirstOpen = reads.length
  await askForProgramme('qa-b')
  expect(reads).toHaveLength(afterFirstOpen)
  await show('qa-b', titleB, titleA, 'تعذّر التحقق')
  // The old enrollment was removed after the employee prepared a link.
  // The dashboard must request that exact old pair, never fallback to A
  // or to a replacement in program B.
  await askForProgramme('qa-b')
  oldEnrollmentRemoved=true
  const beforeRemoved=reads.length
  await action.click()
  await expect(dialog.frameLocator('iframe').getByText('تعذّر فتح السجل الأكاديمي للنطاق المطلوب. ارجع للخدمة واختر البرنامج من جديد.',{exact:true})).toBeVisible()
  expect([...new Set(reads.slice(beforeRemoved))]).toEqual(['?programId=qa-b&enrollmentId=enrollment-qa-b'])
  await dialog.getByRole('button',{name:'إغلاق والعودة للمقر'}).click()
  await expect(dialog).toHaveCount(0)
  recordUnavailable=true
  const beforeUnavailable=reads.length
  await askForProgramme('qa-b',false)
  // Historical turns retain text, not executable links. The current
  // unavailable reply cannot open an academic record.
  await expect(action).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
  expect(reads).toHaveLength(beforeUnavailable)
  expect(questions).toEqual(['qa-a', 'qa-b', 'qa-b', 'qa-b'])
  expect([...new Set(reads)]).toEqual(['?programId=qa-a&enrollmentId=enrollment-qa-a', '?programId=qa-b&enrollmentId=enrollment-qa-b'])
})
})

test('compound reply opens the current clause action only and forgets stale programme actions', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL))
    throw new Error('Campus clause action fixtures require a loopback preview')
  const origin = new URL(baseURL).origin
  const opened: string[] = []
  const posted: string[] = []
  const path = (id: string) => '/dashboard?tab=transcript&programId=' + id
  const currentActionA = 'افتح سجل البرنامج أ'
  const currentActionB = 'افتح سجل البرنامج ب'
  const globalLabel = 'زر عام لا يتبع أي شق'
  const ambiguous = 'أي موعد تقصد في هذا الشق؟'
  const unavailable = 'تعذّر قارئ الامتحان.'
  const phrasing = 'تعذّرت الصياغة؛ السجل نفسه متاح.'
  const askLate = 'وين السجل المتأخر للبرنامج أ؟'
  const lateText = 'هذا رد متأخر من جلسة البرنامج أ.'
  const legacyQuestion = 'وين أتابع طلب قديم وشو موعده؟'
  const legacyLabel = 'متابعة الطلب القديمة'
  const legacyText = 'الطلب موجود في الحساب.'
  let releaseLate!: () => void
  const lateGate = new Promise<void>(resolve => { releaseLate = resolve })
  let lateHandled!: () => void
  const lateDone = new Promise<void>(resolve => { lateHandled = resolve })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/dashboard' && url.searchParams.get('tab') === 'transcript') {
      opened.push(url.pathname + url.search)
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>سجل QA</title>' })
    }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    if (url.pathname === '/api/auth/me') return route.fulfill({ json: {user:{id:'qa-student',role:'STUDENT'}} })
    if (url.pathname === '/api/campus/context') return route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
      role: 'STUDENT', name: 'طالب اصطناعي', cards: [],
      programs: [{id:'qa-a',title:'البرنامج أ'},{id:'qa-b',title:'البرنامج ب'}],
    } })
    if (url.pathname === '/api/campus/presence') return route.fulfill({ json: {ok:true} })
    if (url.pathname !== '/api/campus/talk' || route.request().method() !== 'POST') return route.abort()
    const request = route.request().postDataJSON() as {programId:string;question:string}
    posted.push(request.programId)
    if(request.question===askLate){
      await lateGate
      try {
        await route.fulfill({json:{
          desk:'reception',source:'records',outcome:'answer',answer:lateText,
          parts:[
            {index:1,outcome:'answer',answer:lateText,actions:[{href:path('qa-a'),label:currentActionA}]},
            {index:2,outcome:'clarify',answer:'أي سجل تقصد؟'},
          ],
        }})
      } catch {
        // The old frame aborting the pending request is expected and
        // separately asserted before this reply is released.
      } finally { lateHandled() }
      return
    }
    if (request.question === legacyQuestion) return route.fulfill({json:{
      desk:'reception',source:'records',outcome:'answer',answer:'رد قديم متعدد الأجزاء.',
      actions:[{href:'/apply?tab=track',label:legacyLabel},{href:'/apply?tab=track',label:legacyLabel}],
      parts:[{outcome:'answer',answer:legacyText},{outcome:'clarify',answer:'أي موعد تقصد؟'}],
    }})
    if (request.programId === 'qa-b') return route.fulfill({json:{
      desk:'reception',source:'records',outcome:'answer',answer:'سجل البرنامج ب من الخدمة الرسمية.',
      actions:[{href:path('qa-b'),label:currentActionB}],
    }})
    if (posted.length > 1) return route.fulfill({json:{
      desk:'reception',source:'records',outcome:'answer',answer:'هذا جواب مفرد بلا إجراء.',
    }})
    return route.fulfill({json:{
      desk:'reception',source:'records',outcome:'answer',answer:'نتيجة مركّبة من سجل الاختبار.',
      actions:[{href:'/forgot-password',label:globalLabel}],
      parts:[
        {index:1,outcome:'clarify',answer:ambiguous,actions:[{href:'/contact',label:'زر غير مسموح للاستفسار'}]},
        {index:2,outcome:'unavailable',answer:unavailable},
        {index:4,outcome:'unavailable',answer:phrasing,actions:[
          {href:path('qa-a'),label:currentActionA},{href:'https://external.invalid',label:'زر خارج الأكاديمية'},
        ]},
      ],
    }})
  })
  await page.addInitScript(() => {
    const canvas = HTMLCanvasElement.prototype
    canvas.getContext = new Proxy(canvas.getContext,{
      apply(target,self,args){ return /webgl/i.test(args[0]) ? null : Reflect.apply(target,self,args) },
    })
  })
  await page.goto('/campus#desk=reception', { waitUntil:'domcontentloaded' })
  const panel = page.getByRole('region', {name:/^حوار /})
  const pick = async (id:string) => {
    await panel.getByRole('tab',{name:'خيارات الموظف'}).click()
    await panel.getByRole('combobox',{name:'اختر البرنامج'}).selectOption(id)
    await panel.getByRole('tab',{name:'المحادثة'}).click()
  }
  const ask = async (question:string) => {
    await panel.getByRole('textbox',{name:'سؤال للدليل'}).fill(question)
    await panel.getByRole('button',{name:'إرسال',exact:true}).click()
  }
  await pick('qa-a')
  await ask('وين سجلي، وشو صار بالموضوع الثاني؟')
  const parts = panel.getByRole('list',{name:'نتائج أجزاء السؤال'})
  const items = parts.getByRole('listitem')
  await expect(items).toHaveCount(3)
  await expect(items.nth(0)).toContainText(ambiguous)
  await expect(items.nth(1)).toContainText(unavailable)
  await expect(items.nth(2)).toContainText(phrasing)
  await expect(items.nth(2)).toHaveAttribute('value','4')
  const link = items.nth(2).getByRole('link',{name:currentActionA,exact:true})
  await expect(link).toHaveAttribute('href',path('qa-a'))
  await expect(items.nth(0).getByRole('link')).toHaveCount(0)
  await expect(items.nth(1).getByRole('link')).toHaveCount(0)
  await expect(items.nth(2).getByRole('link')).toHaveCount(1)
  await expect(panel.getByRole('link',{name:globalLabel})).toHaveCount(0)
  expect(opened).toEqual([])
  await link.click()
  const dialog = page.getByRole('dialog',{name:currentActionA,exact:true})
  await expect(dialog.locator('iframe')).toHaveAttribute('src',path('qa-a'))
  await expect.poll(() => opened).toEqual([path('qa-a')])
  await dialog.getByRole('button',{name:'إغلاق والعودة للمقر'}).click()
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeVisible()

  await ask('احكيلي توضيح بشكل عام')
  await expect(panel.getByText('هذا جواب مفرد بلا إجراء.',{exact:true})).toBeVisible()
  await expect(parts).toContainText(phrasing)
  await expect(panel.getByRole('link',{name:currentActionA})).toHaveCount(0)
  await pick('qa-b')
  await ask('وين سجلي الحالي؟')
  await expect(panel.getByRole('link',{name:currentActionB,exact:true})).toHaveAttribute('href',path('qa-b'))
  await expect(panel.getByRole('link',{name:currentActionA})).toHaveCount(0)
  await pick('qa-a')
  const matchingLate = (request: import('@playwright/test').Request) =>
    new URL(request.url()).pathname === '/api/campus/talk' && request.method() === 'POST' &&
    request.postDataJSON().question === askLate
  try {
    const overdue = page.waitForRequest(matchingLate)
    await ask(askLate)
    await overdue
    const aborted = page.waitForEvent('requestfailed', {predicate:matchingLate})
    await pick('qa-b')
    await aborted
    await ask('وين سجلي بعد تبديل البرنامج؟')
    await expect(panel.getByRole('link',{name:currentActionB,exact:true})).toHaveAttribute('href',path('qa-b'))
  } finally {
    releaseLate()
  }
  await lateDone
  await expect(panel.getByText(lateText,{exact:true})).toHaveCount(0)
  await expect(panel.getByRole('link',{name:currentActionA})).toHaveCount(0)
  await expect(panel.getByRole('link',{name:currentActionB,exact:true})).toBeVisible()
  await ask(legacyQuestion)
  await expect(parts.getByText(legacyText,{exact:false})).toBeVisible()
  const legacyAction = panel.getByRole('link',{name:legacyLabel,exact:true})
  await expect(legacyAction).toHaveCount(1)
  await expect(legacyAction).toHaveAttribute('href','/apply?tab=track')
  await expect(parts.getByRole('link',{name:legacyLabel})).toHaveCount(0)
  await ask('وين سجلي الحالي مرة ثانية؟')
  await expect(panel.getByRole('link',{name:currentActionB,exact:true})).toHaveAttribute('href',path('qa-b'))
  await expect(parts.getByText(legacyText,{exact:false})).toBeVisible()
  await expect(legacyAction).toHaveCount(0)
  expect(posted).toEqual(['qa-a','qa-a','qa-b','qa-a','qa-b','qa-b','qa-b'])
  expect(opened).toEqual([path('qa-a')])
  expect(new URL(page.url()).pathname).toBe('/campus')
})

test.describe('strict Campus programme destination', () => {
  test.use({ serviceWorkers: 'block' })
  for (const scenario of ['removed', 'pending-payment', 'matching', 'legacy'] as const) {
    test('a Campus deep link never falls back from B to A: ' + scenario, async ({ page, baseURL }) => {
      if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL))
        throw Error('Programme destination fixtures require a loopback preview')
      const origin = new URL(baseURL).origin
      const requested: string[] = []
      const titleA = 'برنامج ألف اصطناعي'
      const titleB = 'برنامج باء اصطناعي'
      const selector = scenario === 'removed' || scenario === 'legacy' ? 'tab=supervision' : 'section=units'
      const selected = scenario === 'legacy' ? 'qa-a' : 'qa-b'
      await page.route('**/*', route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== origin) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        if (request.method() !== 'GET') return route.abort()
        switch (url.pathname) {
          case '/api/auth/me': return route.fulfill({json:{user:{id:'qa-student',name:'طالب اصطناعي',role:'STUDENT'}}})
          case '/api/programs': return route.fulfill({json:{programs:[{id:'qa-a',titleAr:titleA},{id:'qa-b',titleAr:titleB}]}})
          case '/api/my/enrollments': return route.fulfill({json:{enrollments:[
            {id:'en-a',programId:'qa-a',status:'ACTIVE'},
            ...(scenario==='pending-payment'||scenario==='matching'?[{id:'en-b',programId:'qa-b',status:scenario==='matching'?'ACTIVE':'PENDING_PAYMENT'}]:[]),
          ]}})
          case '/api/progress': {
            const id = url.searchParams.get('programId')
            if (!id) return route.abort()
            requested.push(id)
            const title = id === 'qa-a' ? titleA : titleB
            return route.fulfill({json:{
              enrollmentId:id==='qa-a'?'en-a':'en-b',status:'ACTIVE',progress:0,completedUnits:[],units:[],semesterExams:[],
              program:{id,titleAr:title,titleEn:title,hours:60,units:[],books:[],curriculumReadiness:{approved:true}},
            }})
          }
          case '/api/chat': return route.fulfill({json:{messages:[]}})
          case '/api/assignments': return route.fulfill({json:{assignments:[]}})
          case '/api/my/learning-cohorts': return route.fulfill({json:{cohorts:[]}})
          case '/api/notifications': return route.fulfill({json:{notifications:[],unread:0,total:0}})
          default: return route.abort()
        }
      })
      const marker = scenario === 'legacy' ? '' : '&campusProgramScope=1'
      await page.goto('/dashboard/program/qa-b?' + selector + marker, {waitUntil:'domcontentloaded'})
      if (scenario === 'removed' || scenario === 'pending-payment') {
        await expect(page.getByRole('alert').filter({hasText:'لا يمكن فتح البرنامج المحدد'})).toBeVisible()
        expect(requested).toEqual([])
        await expect(page.getByText(titleA,{exact:true})).toHaveCount(0)
      } else {
        await expect.poll(() => [...new Set(requested)]).toEqual([selected])
        await expect(page.getByText(scenario==='legacy'?titleA:titleB,{exact:true}).first()).toBeVisible()
        await expect(page.getByText('لا يمكن فتح البرنامج المحدد',{exact:false})).toHaveCount(0)
      }
      expect(new URL(page.url()).pathname).toBe('/dashboard/program/qa-b')
    })
  }
})
