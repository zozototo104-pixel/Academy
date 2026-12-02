import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

let bundle = ''
let directory = ''
const origin = 'http://thesis-supervision.test'
const secret = 'PRIVATE_REVIEW_FIXTURE_NEVER_SEND_TO_STUDENT'
const publicText = 'هذه مراسلة عامة مقصودة للطالب فقط'
const research = {
  id: 'fixture-research', title: 'بحث اختباري', abstract: 'خطة اختبار', status: 'PLAN_SUBMITTED',
  planVersion: 1, fileVersion: 1, updatedAt: '2026-12-01T00:00:00.000Z',
}
const workspace = {
  ...research, total: 0, page: 1, pageSize: 15, entries: [], isStudent: false,
  canMessage: true, canPlan: true, canRecommend: true, canPropose: true, canAssign: true, canDelegate: true,
  hasReviewerGrant: true, hasPlanGrant: true, candidates: [{ id: 'fixture-reviewer', name: 'مراجع اختباري' }],
  scopeRevision: 'fixture-revision', delegated: false, staffResearch: research,
}
test.beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'aact-supervision-'))
  const output = join(directory, 'fixture.js')
  execFileSync('bun', ['build', 'tests/fixtures/thesis-supervision-browser.tsx', '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output], { stdio: 'pipe' })
  bundle = readFileSync(output, 'utf8')
})
test.afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

async function openFixture(page: Page, finalReview = false) {
  const posts: Record<string, unknown>[] = []
  const pageErrors: string[] = []
  let workspaceRequests = 0
  page.on('pageerror', error => pageErrors.push(error.stack || error.message))
  const fixture = finalReview ? { ...workspace, status: 'SUBMITTED', canPlan: false,
    staffResearch: { ...research, status: 'SUBMITTED', extractionStatus: 'READY', downloadUrl: '/fixture.pdf' } } : workspace
  // Every request is intercepted: no real account, DB, notifications or network.
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: bundle })
    if (url.pathname === '/api/thesis/supervision' && req.method() === 'GET') {
      workspaceRequests++
      return route.fulfill({ contentType: 'application/json; charset=utf-8', body: JSON.stringify(fixture) })
    }
    if (req.method() === 'POST' && ['/api/thesis/supervision', '/api/supervisor/thesis-decision'].includes(url.pathname)) {
      posts.push(req.postDataJSON())
      return route.fulfill({ json: { ok: true } })
    }
    return route.abort()
  })
  await page.goto(origin)
  try {
    // First distinguish a module/runtime failure from the actual privacy assertions.
    expect(await page.evaluate(() => document.characterSet)).toBe('UTF-8')
    await expect.poll(() => workspaceRequests).toBeGreaterThan(0)
    await expect(page.getByLabel('نوع السجل')).toBeVisible()
    expect(pageErrors).toEqual([])
  } catch (error) {
    const rendered = await page.locator('body').innerText().catch(() => '(unavailable)')
    throw new Error('Supervision fixture failed to mount; requests=' + workspaceRequests
      + '\\nBrowser errors: ' + JSON.stringify(pageErrors)
      + '\\nRendered text: ' + rendered + '\\n' + String(error))
  }
  return posts
}

test('secret draft stays private after switching to student correspondence; actual request contains only public text', async ({ page }) => {
  const posts = await openFixture(page)
  const kind = page.getByLabel('نوع السجل')
  await kind.selectOption('INTERNAL_NOTE')
  await page.getByRole('textbox', { name: /نص الملاحظة الداخلية السرية|ملاحظة أو سبب الإجراء/ }).fill(secret)
  await kind.selectOption('MESSAGE')
  const message = page.getByRole('textbox', { name: /نص المراسلة الظاهر للطالب|ملاحظة أو سبب الإجراء/ })
  const save = page.getByRole('button', { name: 'حفظ مراسلة بحثية' })
  await expect(message).toHaveValue('')
  await expect(save).toBeDisabled()
  expect(posts).toHaveLength(0)
  await kind.selectOption('INTERNAL_NOTE')
  await expect(page.getByLabel('نص الملاحظة الداخلية السرية')).toHaveValue(secret)
  await kind.selectOption('MESSAGE')
  await message.fill(publicText)
  await kind.selectOption('INTERNAL_NOTE')
  await kind.selectOption('MESSAGE')
  await expect(message).toHaveValue(publicText)
  await save.click()
  await expect.poll(() => posts.length).toBe(1)
  expect(posts[0]).toMatchObject({ action: 'MESSAGE', note: publicText, thesisId: 'fixture-research' })
  expect(JSON.stringify(posts)).not.toContain(secret)
})

test('private recommendation, proposal and administrative reason cannot populate public plan decisions', async ({ page }) => {
  const posts = await openFixture(page)
  const kind = page.getByLabel('نوع السجل')
  await kind.selectOption('WRITTEN_RECOMMENDATION')
  await page.getByLabel('نص التوصية العلمية السرية').fill(secret)
  await kind.selectOption('DEFENSE_PROPOSAL')
  await expect(page.getByLabel('نص مقترح المناقشة السري')).toHaveValue('')
  await page.getByLabel('نص مقترح المناقشة السري').fill(secret + '_PROPOSAL')
  await page.getByLabel('سبب التعيين أو التفويض الإداري').fill(secret + '_GRANT')
  await kind.selectOption('MESSAGE')
  await expect(page.getByLabel('نص المراسلة الظاهر للطالب')).toHaveValue('')
  const planNote = page.getByLabel('ملاحظة قرار الخطة الظاهرة للطالب')
  const revise = page.getByRole('button', { name: 'طلب تعديل الخطة', exact: true })
  await expect(planNote).toHaveValue('')
  await expect(revise).toBeDisabled()
  await planNote.fill(publicText)
  await revise.click()
  await expect.poll(() => posts.length).toBe(1)
  expect(posts[0]).toMatchObject({ action: 'REQUEST_PLAN_REVISION', note: publicText })
  expect(JSON.stringify(posts)).not.toContain(secret)
})

test('final readiness does not copy an unsent internal note into the student notification', async ({ page }) => {
  const posts = await openFixture(page, true)
  await page.getByLabel('نوع السجل').selectOption('INTERNAL_NOTE')
  await page.getByLabel('نص الملاحظة الداخلية السرية').fill(secret)
  await expect(page.getByLabel('ملاحظة قرار النسخة النهائية الظاهرة للطالب')).toHaveValue('')
  await expect(page.getByRole('button', { name: 'طلب تعديل النسخة النهائية', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'اعتماد جاهزية النسخة', exact: true }).click()
  await expect.poll(() => posts.length).toBe(1)
  expect(posts[0]).toMatchObject({ action: 'READY', note: '', id: 'fixture-research' })
  expect(JSON.stringify(posts)).not.toContain(secret)
})

async function openStudentFixture(page: Page, kind: 'historical' | 'CONDITIONAL_PASS' | 'REVISION_REQUIRED' | 'REDEFENSE_REQUIRED') {
  const errors: string[] = []
  const mutations: string[] = []
  let loaded = 0
  page.on('pageerror', e => errors.push(e.message))
  const historical = kind === 'historical'
  const status = historical ? 'RESULT_APPROVED' : kind === 'REDEFENSE_REQUIRED' ? 'SUBMITTED' : 'FINAL_NEEDS_REVISION'
  const studentThesis = {
    ...research, status, defenseMode: 'ACADEMY',
    defenseDate: null, defenseStatus: null, defenseCompletedAt: null,
    resultScore: historical ? 85 : null, writtenScore: historical ? 80 : null, passed: null,
    defenseSessions: historical ? [] : [{ id: 'completed-attempt', state: 'COMPLETED',
      outcomeDecisions: [{ kind, phase: 'DECISION', studentInstructions: 'تعليمات اللجنة للاختبار', fileVersion: 1, createdAt: research.updatedAt }] }],
  }
  const admission = { id: 'fixture-admission', programId: 'fixture-program',
    status: historical ? 'RESULT_APPROVED' : 'THESIS', program: { titleAr: 'برنامج اختباري' } }
  const payload = { thesis: studentThesis, admission, admissions: [{ id: admission.id, programTitle: 'برنامج اختباري', enrollmentStatus: 'ACTIVE' }],
    thesisGate: { required: true, open: true, reasons: [], cumulative: 60 }, thesisPlan: null,
    titleRequests: [], topics: [], titleScopeClear: true, deadline: null }
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    if (req.method() !== 'GET') { mutations.push(req.method() + ' ' + url.pathname); return route.abort() }
    if (url.pathname === '/student') return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>' })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: bundle })
    if (url.pathname === '/api/thesis') { loaded++; return route.fulfill({ json: payload }) }
    return route.abort()
  })
  await page.goto(origin + '/student')
  try {
    await expect.poll(() => loaded).toBeGreaterThan(0)
    await expect(page.getByRole('heading', { name: 'رحلة بحث التخرج', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'مناقشة بحث التخرج', exact: true })).toBeVisible()
  } catch (error) {
    throw new Error('Student fixture failed; requests=' + loaded + '\nBrowser errors: ' + JSON.stringify(errors) + '\n' + String(error))
  }
  return { errors, mutations }
}

test('student historical grade with null verdict is not displayed as failure', async ({ page }) => {
  const { errors, mutations } = await openStudentFixture(page, 'historical')
  await expect(page.getByText(/النتيجة: قرار الاجتياز غير محدد — راجع الإدارة/)).toBeVisible()
  await expect(page.getByText('85', { exact: true })).toBeVisible()
  await expect(page.getByText(/النتيجة: لم يجتز/)).toHaveCount(0)
  await expect(page.getByRole('listitem').filter({ hasText: 'اعتماد النتيجة النهائية' })).toContainText('قرار الاجتياز غير محدد')
  expect(errors).toEqual([])
  expect(mutations).toEqual([])
})

for (const kind of ['CONDITIONAL_PASS', 'REVISION_REQUIRED', 'REDEFENSE_REQUIRED'] as const) {
  test('student journey preserves completed attempt and pending decision: ' + kind, async ({ page }) => {
    const { errors, mutations } = await openStudentFixture(page, kind)
    const stage = page.getByRole('listitem').filter({ hasText: 'تنفيذ المناقشة' })
    await expect(stage).toContainText('مكتمل')
    await expect(stage).not.toContainText('مغلق')
    await expect(stage).toContainText('اكتملت المحاولة السابقة')
    await expect(page.getByRole('listitem').filter({ hasText: 'اعتماد النتيجة النهائية' })).toContainText('يحتاج إجراء')
    await expect(page.getByText('تعليمات اللجنة للاختبار', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'دخول قاعة المناقشة' })).toHaveCount(0)
    await expect(page.getByText(/النتيجة: لم يجتز/)).toHaveCount(0)
    expect(errors).toEqual([])
    expect(mutations).toEqual([])
  })
}
