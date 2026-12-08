import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test, type Page, type TestInfo } from '@playwright/test'

function requiredEnv(name: string) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required environment variable: ${name}`)
  return value
}

async function login(page: Page, email: string, password: string) {
  const response = await page.request.post('/api/auth/login', { data: { email, password } })
  const body = await response.json().catch(() => ({}))
  expect(response.ok(), `Login failed for ${email}: ${response.status()} ${JSON.stringify(body).slice(0, 900)}`).toBeTruthy()
  // Cookie-based login: the raw session token arrives only as the
  // httpOnly aact_session cookie; it doubles as the bearer token.
  const sessionCookie = response.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value).join('; ')
  const sessionToken = decodeURIComponent(sessionCookie.match(/aact_session=([^;]+)/)?.[1] || '')
  expect(sessionToken, 'Login must set the aact_session session cookie').toBeTruthy()
  return { token: sessionToken, user: body.user }
}

async function setBrowserToken(page: Page, token: string) {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.evaluate((t) => {
    localStorage.setItem('aact_token', t)
    localStorage.setItem('aact_startup_seen_v2', '1')
    sessionStorage.setItem('aact_skip_startup', '1')
  }, token)
}

async function createFullJourneyStudent(page: Page, adminToken: string) {
  const setupRes = await page.request.post('/api/admin/full-journey', {
    headers: { Authorization: `Bearer ${adminToken}` },
    timeout: 90_000,
  })
  const setup = await setupRes.json().catch(() => ({}))
  expect(setupRes.ok(), `Full journey setup failed: ${setupRes.status()} ${JSON.stringify(setup).slice(0, 1200)}`).toBeTruthy()
  expect(setup.ok, `Full journey setup returned non-ok: ${JSON.stringify(setup.steps || setup).slice(0, 1200)}`).toBe(true)
  return setup
}

async function assertNoPageHorizontalOverflow(page: Page, label: string) {
  const width = await page.evaluate(() => {
    const inner = window.innerWidth
    const doc = document.documentElement.scrollWidth
    const body = document.body.scrollWidth
    const clippedByOverflowAncestor = (el: HTMLElement, rect: DOMRect) => {
      let parent = el.parentElement
      while (parent && parent !== document.body && parent !== document.documentElement) {
        const style = window.getComputedStyle(parent)
        const clipsX = ['hidden', 'clip'].includes(style.overflowX) || ['hidden', 'clip'].includes(style.overflow)
        if (clipsX) {
          const parentRect = parent.getBoundingClientRect()
          const childEscapesParent = rect.left < parentRect.left - 1 || rect.right > parentRect.right + 1 || rect.width > parentRect.width + 1
          const parentIsViewportSafe = parentRect.left >= -4 && parentRect.right <= inner + 4
          if (childEscapesParent && parentIsViewportSafe) return true
        }
        parent = parent.parentElement
      }
      return false
    }
    const offenders = Array.from(document.querySelectorAll<HTMLElement>('body *'))
      .map((el) => {
        const rect = el.getBoundingClientRect()
        const style = window.getComputedStyle(el)
        return {
          tag: el.tagName.toLowerCase(),
          className: String(el.className || '').slice(0, 160),
          text: String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
          position: style.position,
          display: style.display,
          visibility: style.visibility,
          opacity: Number.parseFloat(style.opacity || '1'),
          clipped: clippedByOverflowAncestor(el, rect),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      })
      .filter((item) => item.display !== 'none' && item.visibility !== 'hidden' && item.opacity > 0.05 && item.height > 0 && item.width > 0)
      .filter((item) => !item.clipped)
      .filter((item) => item.position !== 'fixed' && (item.left < -4 || item.right > inner + 4 || item.width > inner + 4))
      .slice(0, 12)
    const previousX = window.scrollX
    window.scrollTo(9999, window.scrollY)
    const actualScrollX = window.scrollX
    window.scrollTo(previousX, window.scrollY)
    return { inner, doc, body, actualScrollX, offenders }
  })
  expect(width.doc, `${label} root has horizontal page overflow: ${JSON.stringify(width)}`).toBeLessThanOrEqual(width.inner + 4)
  expect(width.actualScrollX, `${label} can actually scroll horizontally: ${JSON.stringify(width)}`).toBeLessThanOrEqual(1)
  expect(width.offenders, `${label} has visible non-fixed elements outside viewport: ${JSON.stringify(width)}`).toHaveLength(0)
}

async function assertMobileFormControlsFit(page: Page, selector: string, label: string) {
  const summary = await page.locator(selector).evaluate((root) => {
    const viewport = window.innerWidth
    const controls = Array.from(root.querySelectorAll<HTMLElement>('input, textarea, select, [data-slot="select-trigger"]'))
      .filter((node) => {
        const style = getComputedStyle(node)
        return node.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
      })
      .map((node) => {
        const rect = node.getBoundingClientRect()
        return {
          label: node.getAttribute('aria-label') || node.getAttribute('data-slot') || node.tagName.toLowerCase(),
          left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width),
        }
      })
    return { viewport, count: controls.length, outside: controls.filter((c) => c.left < -3 || c.right > viewport + 3 || c.width > viewport + 3) }
  })
  expect(summary.count, label + ' has no visible controls to validate').toBeGreaterThan(0)
  expect(summary.outside, label + ' has controls outside the phone: ' + JSON.stringify(summary)).toHaveLength(0)
}

async function collectMobileMetric(page: Page, path: string) {
  await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 45_000 })
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})
  await assertNoPageHorizontalOverflow(page, path)
  const support = page.getByRole('button', { name: 'افتح وكيل واتساب الذكي للأكاديمية' })
  await expect(support).toBeVisible()
  await support.scrollIntoViewIfNeeded()
  return support.evaluate(node => {
    const header = document.querySelector('header')?.getBoundingClientRect()
    const rect = node.getBoundingClientRect()
    let fixedAncestor = false
    for (let element: Element | null = node; element; element = element.parentElement) {
      if (getComputedStyle(element).position === 'fixed') fixedAncestor = true
    }
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      headerHeight: Math.round(header?.height || 0),
      fixedAncestor,
      supportFits: rect.left >= -2 && rect.right <= window.innerWidth + 2 && rect.top >= -2 && rect.bottom <= window.innerHeight + 2,
    }
  })
}

function md(report: any) {
  const rows = report.checks.map((c: any) => `| ${c.name} | ${c.ok ? '✅' : '❌'} | ${String(c.detail || '').replace(/\|/g, '/')} |`).join('\n')
  return `# AACT Mobile UX Guardrails Report\n\nGenerated: ${new Date().toISOString()}\n\nViewport: 390x844\n\n| Check | Result | Detail |\n|---|---|---|\n${rows}\n`
}

test.describe('AACT mobile UX guardrails suite', () => {
  test.setTimeout(180_000)

  test('mobile layout avoids overflow, cramped tabs, unsafe floating buttons, and tall menus', async ({ page }, testInfo: TestInfo) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const checks: Array<{ name: string; ok: boolean; detail?: string }> = []

    for (const path of ['/', '/programs', '/apply', '/verify']) {
      const metric = await collectMobileMetric(page, path)
      expect(metric.headerHeight, `${path} mobile header is too tall`).toBeLessThanOrEqual(72)
      expect(metric.fixedAncestor, `${path} mobile support must not overlay operational content`).toBe(false)
      expect(metric.supportFits, `${path} docked support must be reachable within viewport`).toBe(true)
      checks.push({ name: `لا يوجد تمدد أفقي في ${path}`, ok: true, detail: `header=${metric.headerHeight}px dockedSupport=${metric.supportFits}` })
    }

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByLabel('القائمة').click()
    await expect(page.getByText('القائمة الرئيسية')).toBeVisible()
    const menu = page.getByText('القائمة الرئيسية').locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]')
    const menuBox = await menu.boundingBox()
    expect(menuBox?.height || 0, `Mobile menu should fit within viewport: ${JSON.stringify(menuBox)}`).toBeLessThanOrEqual(780)
    await assertNoPageHorizontalOverflow(page, 'mobile-menu')
    checks.push({ name: 'القائمة الهاتفية قابلة للتمرير ولا تتجاوز ارتفاع الشاشة', ok: true, detail: `${Math.round(menuBox?.height || 0)}px` })
    await page.getByLabel('القائمة').click()

    await page.getByLabel(/افتح وكيل واتساب الذكي/).click()
    await expect(page.getByText('وكيل واتساب الذكي').first()).toBeVisible()
    const chatBox = await page.getByText('وكيل واتساب الذكي').first().locator('xpath=ancestor::div[contains(@class,"rounded-3xl")][1]').boundingBox()
    expect(chatBox?.width || 0, `WhatsApp assistant popup is wider than mobile viewport: ${JSON.stringify(chatBox)}`).toBeLessThanOrEqual(390)
    expect(chatBox?.height || 0, `WhatsApp assistant popup is too tall: ${JSON.stringify(chatBox)}`).toBeLessThanOrEqual(700)
    checks.push({ name: 'نافذة وكيل واتساب مناسبة للهاتف ولا تغطي الشاشة كاملة', ok: true, detail: `${Math.round(chatBox?.width || 0)}x${Math.round(chatBox?.height || 0)}px` })
    await page.getByLabel(/إغلاق وكيل واتساب الذكي/).click()

    const adminLogin = await login(page, requiredEnv('E2E_ADMIN_EMAIL'), requiredEnv('E2E_ADMIN_PASSWORD'))
    const setup = await createFullJourneyStudent(page, adminLogin.token)
    const studentLogin = await login(page, setup.student.email, setup.student.password)
    await setBrowserToken(page, studentLogin.token)
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded', timeout: 45_000 })
    await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => {})
    await assertNoPageHorizontalOverflow(page, 'student-dashboard')
    // Main dashboard tabs live in a hidden Radix TabsList; the student navigates
    // via visible controls (a nav select at phone width). Assert the internal
    // active state with includeHidden, and prove the section by visible content.
    const programsTab = page.getByRole('tab', { name: /برامجي/, includeHidden: true })
    await expect(programsTab).toHaveAttribute('data-state', 'active')
    await expect(page.getByText(setup.program.title).first()).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: /المحتوى والواجبات/ }).click()
    await expect(page.getByRole('tab', { name: /أدلة الدراسة/ })).toBeVisible()
    const visibleTabs = await page.getByRole('tab').evaluateAll((tabs) => tabs.filter((t) => (t as HTMLElement).offsetParent !== null).map((t) => {
      const box = (t as HTMLElement).getBoundingClientRect()
      return { text: (t.textContent || '').trim(), width: Math.round(box.width), height: Math.round(box.height) }
    }))
    expect(visibleTabs.every((t) => t.height >= 32), `Mobile tabs are too cramped: ${JSON.stringify(visibleTabs)}`).toBeTruthy()
    checks.push({ name: 'تبويبات بوابة الطالب قابلة للقراءة والضغط على الهاتف', ok: true, detail: visibleTabs.map((t) => `${t.text}:${t.width}x${t.height}`).join(' / ') })

    // At phone width the visible navigation is a select; use it to open payments.
    await page.getByLabel('القائمة الكاملة لتبويبات بوابة الطالب').selectOption('payments')
    await expect(page.getByText(/قواعد فتح الاختبارات حسب السداد/)).toBeVisible()
    await assertNoPageHorizontalOverflow(page, 'student-payments')
    checks.push({ name: 'تبويب الدفعات لا يسبب تمدداً أفقياً على الهاتف', ok: true })

    // Admin tabs at phone width (Haris 2026-11-12): the books workspace and
    // the system settings tab scrolled horizontally because Radix select
    // triggers carried their full selected label as intrinsic min-content
    // width inside grids without min-w-0. The books check covers the
    // program picker (the wide element); the outline/buttons rows are
    // pinned by tests/admin/mobile-overflow-guard.test.ts.
    const adminSession = await login(page, requiredEnv('E2E_ADMIN_EMAIL'), requiredEnv('E2E_ADMIN_PASSWORD'))
    await setBrowserToken(page, adminSession.token)
    await page.goto('/admin', { waitUntil: 'domcontentloaded', timeout: 45_000 })
    await page.waitForLoadState('networkidle', { timeout: 12_000 }).catch(() => {})
    await page.getByRole('tab', { name: /الكتب والاختبارات/ }).click()
    await expect(page.getByText('اختر الدرجة ثم التخصص لإدارة الكتب والاختبارات')).toBeVisible({ timeout: 30_000 })
    await assertNoPageHorizontalOverflow(page, 'admin-books')
    checks.push({ name: 'تبويب الكتب لا يسبب تمدداً أفقياً على الهاتف', ok: true })
    await page.getByRole('tab', { name: /البريد والدفع والفيديو/ }).click()
    await page.getByRole('tab', { name: /Gemini \/ AI/ }).click()
    await page.getByRole('button', { name: /سياسات توجيه الذكاء/ }).click()
    const routingPanel = '#gemini-section-routing'
    await expect(page.locator(routingPanel)).toBeVisible({ timeout: 30_000 })
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await assertNoPageHorizontalOverflow(page, 'admin-system-routing-' + width)
      await assertMobileFormControlsFit(page, routingPanel, 'admin-system-routing-' + width)
      const firstSelect = page.locator(routingPanel + ' [data-slot="select-trigger"]').first()
      // The selected AI model must be readable (wrapped), not clipped off-screen.
      const visibleLabel = firstSelect.locator('span.min-w-0.flex-1')
      await expect(visibleLabel).toBeVisible()
      await expect(visibleLabel).toHaveCSS('white-space', 'normal')
      await firstSelect.click()
      const dropdown = page.locator('[data-slot="select-content"]').last()
      await expect(dropdown).toBeVisible()
      const rect = await dropdown.boundingBox()
      expect(rect, 'Open AI-provider menu must have a bounding box').toBeTruthy()
      expect(rect!.x, 'AI-provider menu starts before the viewport').toBeGreaterThanOrEqual(-3)
      expect(rect!.x + rect!.width, 'AI-provider menu extends past the viewport').toBeLessThanOrEqual(width + 3)
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: /مزوّدو النصوص والمفاتيح/ }).click()
    await assertMobileFormControlsFit(page, '#gemini-section-providers', 'admin-system-providers')
    await assertNoPageHorizontalOverflow(page, 'admin-system-providers')
    checks.push({ name: 'حقول النظام واختيارات المزوّدين لا تخرج عن 320/375/390/430px', ok: true })

    const report = { generatedAt: new Date().toISOString(), checks }
    await mkdir('test-results/mobile-ux', { recursive: true }).catch(() => {})
    const jsonPath = 'test-results/mobile-ux/report.json'
    const mdPath = 'test-results/mobile-ux/report.md'
    await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8')
    await writeFile(mdPath, md(report), 'utf8')
    await testInfo.attach('mobile-ux-report-json', { path: jsonPath, contentType: 'application/json' })
    await testInfo.attach('mobile-ux-report-md', { path: mdPath, contentType: 'text/markdown' })
  })
})

// This test mounts the real flexible-learning React workspaces and the real
// Tailwind stylesheet in Chromium. All API responses are synthetic; no
// deployment credentials, production requests or database writes are allowed.
test('isolated flexible learning workspaces fit admin, supervisor and student on phones and laptop', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  const { execFileSync } = await import('node:child_process')
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { createRequire } = await import('node:module')
  const dir = mkdtempSync(join(process.cwd(), '.flexible-browser-'))
  const origin = 'http://flexible-learning.test'
  const title = 'برنامج التعليم المرن الاختباري — الإدارة والقيادة المهنية المتقدمة'
  const errors: string[] = []
  const unexpected: string[] = []
  const report: {role:string;width:number;ok:boolean}[] = []
  let started = false
  let createAttempts = 0
  let savedLectures = 0
  let failNextCreate = false
  let releaseSecondOptions: (()=>void) | undefined
  let reviewCurrent = true
  let role = 'admin'
  page.on('pageerror', error => errors.push(error.message))
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import { createRoot } from 'react-dom/client'
import { LearningPlansWorkspace } from '@/components/aact/LearningPlansWorkspace'
import { StudentLearningCohorts } from '@/components/aact/StudentLearningCohorts'
import { AdminLectures } from '@/components/aact/AdminLectures'
import { StudentLectures } from '@/components/aact/StudentLectures'
const role = window.location.pathname.slice(1)
createRoot(document.getElementById('root')!).render(role === 'my-lectures' ? <StudentLectures /> : role === 'lectures' ? <AdminLectures /> : role === 'student' ? <StudentLearningCohorts /> : <LearningPlansWorkspace surface={role === 'admin' ? 'admin' : 'supervisor'} />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+output], {stdio:'pipe'})
    const requireModule = createRequire(join(process.cwd(), 'package.json'))
    const postcss = requireModule('postcss')
    const tailwindModule = requireModule('@tailwindcss/postcss')
    const tailwind = tailwindModule.default ?? tailwindModule
    const cssPath = join(process.cwd(), 'src/app/globals.css')
    const css = (await postcss([tailwind({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
    expect(css).toContain('.min-w-0')
    expect(css).toContain('.flex-wrap')
    const bundle = readFileSync(output, 'utf8')
    const date = '2026-12-01T10:00:00.000Z'
    const plan = {programId:'fixture-program',supervisorId:'fixture-supervisor',supervisor:{id:'fixture-supervisor',name:'مشرف البرنامج الاختباري'},teachingMode:'HYBRID',contentPolicy:'PROGRESSIVE',startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:4,plannedStartAt:null,outline:'خطة التدريس التجريبية',assessmentPlan:'التقييم وفق اللوائح الحالية',status:'APPROVED',revision:3,deferredEnrollmentEnabled:true,program:{titleAr:title,active:true,registrationStatus:'OPEN',academicApproved:false,academicReadinessStatus:'NEEDS_PREPARATION',_count:{admissions:2,enrollments:1}}}
    const uploadMock: { finish?: () => void } = {}
    const releaseVideoInit=()=>uploadMock.finish?.()
    let policyDecision:'PENDING'|'RETURNED'|null=null
    const policyRow=()=>({id:'policy-sample',baseRevision:3,proposedByName:'مشرف اختبار',reason:'تدرج المواد المقترح',status:policyDecision,previousTeachingMode:plan.teachingMode,previousContentPolicy:plan.contentPolicy,teachingMode:'HUMAN_LED',contentPolicy:'MIXED',decidedByName:policyDecision==='RETURNED'?'الإدارة':null,decisionReason:policyDecision==='RETURNED'?'وضّح توزيع المواد':null})
    const baseCohort = {revision:1,planRevision:3,startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:4,plannedStartAt:null,stalePlan:false}
    const cohorts = [{...baseCohort,id:'active',title:'الدفعة النشطة',status:'SCHEDULE_APPROVED',activatedAt:date,scheduledStartAt:date,eligibleCount:2,members:[{enrollmentId:'enrolled-a',name:'طالب اختبار أول',eligible:true},{enrollmentId:'enrolled-b',name:'طالب اختبار ثان',eligible:true}],waiting:[]},{...baseCohort,id:'waiting',title:'الدفعة الجديدة',status:'COLLECTING',activatedAt:null,scheduledStartAt:null,eligibleCount:0,members:[],waiting:[{admissionId:'waiting-a',name:'طالب في الانتظار',eligible:true}]}]
    const book = {id:'book',title:'كتاب اختباري للقيادة وإدارة المؤسسات',semester:1,linkReadStatus:'TEXT_EXTRACTED'}
    await page.route('**/*', async route => {
      const req=route.request(), u=new URL(req.url())
      if(u.origin!==origin){unexpected.push('external '+u.origin);return route.abort()}
      if(req.method()==='POST' && u.pathname==='/api/admin/lectures/series'){
        createAttempts++
        const payload=req.postDataJSON()
        expect(payload.programId).toBe(plan.programId)
        if(failNextCreate){failNextCreate=false;return route.fulfill({status:400,json:{error:'اختبار رفض حفظ المحاضرة'}})}
        savedLectures++
        return route.fulfill({json:{series:{id:'fixture-series-'+savedLectures}}})
      }
      if(req.method()==='POST' && u.pathname==='/api/admin/lectures/videos/upload/init'){
        await new Promise<void>(resolve=>{uploadMock.finish=resolve})
        return route.fulfill({status:503,json:{error:'اختبار تعذر بدء الرفع'}})
      }
      if(req.method()==='POST' && u.pathname==='/api/admin/lectures/videos'){
        expect(req.postDataJSON()).toMatchObject({programId:plan.programId,title:'فيديو لم يُحفظ',url:'https://media.example.test/sample.mp4'})
        return route.fulfill({status:400,json:{error:'اختبار رفض حفظ الفيديو'}})
      }
      if(req.method()==='PATCH'&&u.pathname==='/api/learning-plans'){
        const data=req.postDataJSON()
        if(role==='supervisor'&&policyDecision===null){
          expect(data).toEqual({programId:plan.programId,revision:3,action:'proposePolicy',teachingMode:'HUMAN_LED',contentPolicy:'MIXED',reason:'تدرج المواد المقترح'})
          policyDecision='PENDING'
        }else{
          expect(role).toBe('admin');expect(policyDecision).toBe('PENDING')
          expect(data).toEqual({programId:plan.programId,revision:3,action:'decidePolicy',proposalId:'policy-sample',decision:'RETURNED',reason:'وضّح توزيع المواد'})
          policyDecision='RETURNED'
        }
        return route.fulfill({json:{proposal:policyRow()}})
      }
      if(req.method()!=='GET'){unexpected.push(req.method()+' '+u.pathname);return route.abort()}
      if(['/admin','/supervisor','/student','/lectures','/my-lectures'].includes(u.pathname))return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><main id="root" class="mx-auto w-full min-w-0 max-w-7xl p-3"></main><script type="module" src="/fixture.js"></script></body></html>'})
      if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript; charset=utf-8',body:bundle})
      if(u.pathname==='/fixture.css')return route.fulfill({contentType:'text/css; charset=utf-8',body:css})
      if(u.pathname==='/favicon.ico')return route.fulfill({status:204})
      if(u.pathname==='/api/my/lecture-videos')return route.fulfill({json:{videos:[]}})
      if(u.pathname==='/api/my/lectures')return route.fulfill({json:{sessions:['PRESENT','ABSENT','JOINED',null,'ABSENT'].map((myAttendance,i)=>({id:'att-'+i,title:'لقاء تجريبي '+i,myAttendance,startsAt:'2020-01-01T09:00:00Z',endsAt:'2020-01-01T10:00:00Z',joinOpensAt:'2020-01-01T08:45:00Z',deliveryMode:'EXTERNAL_LINK',status:i===4?'CANCELLED':'ENDED'}))}})
      if(u.pathname==='/api/admin/lectures/sessions/list')return route.fulfill({json:{sessions:[]}})
      if(u.pathname==='/api/admin/lectures/videos/list')return route.fulfill({json:{videos:[],storageConfigured:true}})
      if(u.pathname==='/api/admin/supervisors')return route.fulfill({json:{supervisors:[plan.supervisor]}})
      if(u.pathname==='/api/programs')return route.fulfill({json:{programs:[{id:plan.programId,titleAr:title,units:[]},{id:'other-program',titleAr:'البرنامج الآخر',units:[]}]}})
      if(u.pathname==='/api/learning-cohorts/lecture-options'){
        const programId=u.searchParams.get('programId')
        if(programId==='other-program') await new Promise<void>(resolve=>{releaseSecondOptions=resolve})
        const first=programId===plan.programId
        return route.fulfill({json:{cohorts:[{id:first?'active':'other-cohort',programId,title:first?'دفعة البرنامج الأولى':'دفعة البرنامج الآخر',activatedAt:date}]}})
      }
      if(u.pathname==='/api/learning-result-queue'){
        expect(u.searchParams.get('programId')).toBe(plan.programId)
        expect(u.searchParams.get('cohortId')).toBe('active')
        const review=u.searchParams.get('recommendationId')
        if(review){expect(role).toBe('admin');expect(review).toBe('fixture-rec')}
        const item={id:'fixture-rec',at:date,name:'طالب نتيجة الفصل',cohort:'الدفعة النشطة',semester:1}
        return route.fulfill({json:{admin:role==='admin',next:null,items:review?reviewCurrent?[{...item,result:{average:80,components:[{key:'exam',label:'امتحان الفصل',score:80,exempt:false}]}}]:[]:[item]}})
      }
      if(u.pathname==='/api/learning-plans')return route.fulfill({json:{plans:[{...plan,policyApprovalBlockedByUse:true,policyAmendments:policyDecision?[policyRow()]:[]}],programs:[],supervisors:[plan.supervisor]}})
      if(u.pathname==='/api/learning-cohorts')return route.fulfill({json:{cohorts,deferredEnrollmentEnabled:true,candidates:[],waitingCandidates:[]}})
      if(u.pathname==='/api/learning-cohorts/pre-cohort-refunds'){expect(role).toBe('admin');return route.fulfill({json:{waitingCandidates:[],refundRequests:[]}})}
      if(u.pathname==='/api/learning-lecturers')return route.fulfill({json:{assignments:[],candidates:[],own:[]}})
      if(u.pathname==='/api/learning-materials')return route.fulfill({json:{cohorts:[{id:'active',title:'الدفعة النشطة'}],releaseEnabled:true,canPlan:true,semestersCount:2,books:[book],lectures:[],materials:[{id:'published',title:'مادة معتمدة منشورة',semester:1,dueAt:date,status:'CONFIRMED',revision:1,book,sourcePresent:true,overdue:false,releasedAt:date,releaseCohortId:'active'}]}})
      if(u.pathname==='/api/learning-shared-message-recipients'){
        const selected=u.searchParams.get('cohortId')
        expect(u.searchParams.get('programId')).toBe(plan.programId)
        return route.fulfill({json:{scope:role==='admin'?'ADMIN':'SUPERVISION',recipients:selected==='waiting'?[{id:'waiting-a',fullName:'طالب مراسلة تجريبي',reference:'TEST-238-A'},{id:'waiting-b',fullName:'طالب مراسلة تجريبي',reference:'TEST-238-B'}]:[],next:null}})
      }
      if(u.pathname==='/api/supervisor/messages'){
        expect(u.searchParams.get('admissionId')).toBe('waiting-a')
        expect(u.searchParams.get('scope')).toBe(role==='admin'?'ADMIN':'SUPERVISION')
        return route.fulfill({json:{messages:[]}})
      }
      if(u.pathname==='/api/learning-shared-overview'){
        expect(u.searchParams.get('programId')).toBe(plan.programId)
        const selected=cohorts.find(c=>c.id===u.searchParams.get('cohortId'))??null
        return route.fulfill({json:{cohorts,selected,launchReady:null,scheduleApprovalsPending:0,plan:{status:plan.status,revision:plan.revision,curriculumApproved:false},waiting:{waiting:selected?.id==='active'?0:1,financeEligible:selected?.id==='active'?0:1,launchEligible:selected?.id==='active'?0:1},enrolled:{count:selected?.id==='waiting'?0:2,eligible:selected?.id==='waiting'?0:2},activated:selected?.id==='waiting'?0:2,sessions:{},attendance:{},material:{required:1,received:0,confirmed:1,released:1,overdue:0},exams:{},assignments:{},audit:{events:[],next:null}}})
      }
      if(u.pathname==='/api/learning-academic-monitor')return route.fulfill({json:{planStatus:'APPROVED',revision:3,assessmentPlan:plan.assessmentPlan,officialApproval:false,officialStatus:'NEEDS_PREPARATION',semestersDeclared:2,generatedAt:date,semesters:[{semester:1,counts:{books:1,analyzedBooks:1,units:0,approvedUnitsWithObjectives:0,unitExams:0,readyUnitExams:0,semesterExams:0,readySemesterExams:0,assignments:0,publishedAssignments:0,confirmedMaterials:1,materials:1,overdueMaterials:0},issues:['unitReview','semesterExams'],books:[{...book,hasStoredText:true,knowledgeItems:5}],units:[],exams:[],assignments:[]}]}})
      if(u.pathname==='/api/my/learning-cohorts')return route.fulfill({json:{cohorts:[{enrollmentId:'student-fixture',programId:plan.programId,programTitle:title,title:'الدفعة الجديدة',status:started?'STARTED':'SCHEDULE_APPROVED',waiting:!started,scheduledStartAt:date}]}})
      unexpected.push('GET '+u.pathname);return route.abort()
    })
    for (role of ['admin','supervisor','student']) {
      await page.setViewportSize({width:390,height:844})
      await page.goto(origin+'/'+role)
      if(role==='student'){
        await expect(page.getByRole('heading',{name:'دفعاتي الدراسية'})).toBeVisible()
        await expect(page.getByText(/لا تُحتسب مدة الانتظار/)).toBeVisible()
        started=true
        await page.getByRole('button',{name:'تحديث',exact:true}).click()
        await expect(page.getByText('بدأت الدراسة',{exact:true})).toBeVisible()
        await expect(page.getByText(/لا تُحتسب مدة الانتظار/)).toHaveCount(0)
      }else{
        await page.getByRole('button',{name:title+' — خطة معتمدة'}).click()
        const overview=page.getByRole('region',{name:'ملف المتابعة المشترك'})
        await expect(overview.getByRole('tab',{name:'الخطة',exact:true})).toHaveAttribute('aria-selected','true')
        await expect(overview.getByText('حالة الخطة',{exact:true})).toBeVisible()
        await expect(overview.getByRole('heading',{name:'الدفعات الدراسية للبرنامج'})).toBeHidden()
        await overview.getByLabel('نطاق المتابعة').selectOption('waiting')
        await overview.getByRole('tab',{name:'الدفعات والطلاب والمحاضرون'}).click()
        await expect(overview.locator('dd').getByText('تجميع الطلاب',{exact:true})).toBeVisible()
        await expect(overview.getByRole('heading',{name:'الدفعات الدراسية للبرنامج'})).toBeVisible()
        await expect(overview.getByText(/المتبقي لاستكمال الحد الأدنى: 1/)).toBeVisible()
        const recommendSchedule = overview.getByRole('button',{name:'رفع الموعد للاعتماد'})
        if (role === 'admin') await expect(recommendSchedule).toHaveCount(0)
        else await expect(recommendSchedule).toBeDisabled()
        await expect(overview.getByRole('button',{name:'إطلاق الدراسة',exact:true})).toHaveCount(0)
        await overview.getByRole('tab',{name:'الكتب والمواد'}).click()
        await expect(overview.getByRole('heading',{name:'مادة معتمدة منشورة'})).toBeVisible()
        await expect(overview.getByRole('button',{name:'سحب الإتاحة',exact:true})).toHaveCount(role==='admin'?1:0)
        await overview.getByRole('tab',{name:'الاختبارات والتقييمات'}).click()
        await expect(overview.getByRole('heading',{name:'الرقابة الأكاديمية والتقييمات'})).toBeVisible()
        await overview.getByText('تفاصيل المواد والتقييمات',{exact:true}).click()
        await expect(overview.getByText(/عناصر المعرفة: 5/)).toBeVisible()
        await overview.getByRole('tab',{name:'متابعة اللقاءات'}).click()
        await expect(overview.getByRole('heading',{name:'ملخص المحاضرات واللقاءات'})).toBeVisible()
        await overview.getByRole('tab',{name:'متابعة الحضور والغياب'}).click()
        await expect(overview.getByRole('heading',{name:'سجل مؤشرات الحضور والغياب'})).toBeVisible()
        await overview.getByRole('tab',{name:'القرارات والاعتمادات'}).click()
        await expect(overview.getByRole('heading',{name:'القرارات والاعتمادات'})).toBeVisible()
        await overview.getByLabel('نطاق المتابعة').selectOption('active')
        await expect(overview.getByText('المؤهلون في الدفعة / الحد الأدنى',{exact:true}).locator('..').locator('dd')).toHaveText(/^[2٢] \/ [2٢]$/)
        await overview.getByRole('button',{name:'عرض التوصيات'}).click()
        await expect(overview.getByText(/طالب نتيجة الفصل/)).toBeVisible()
        const reviewButton=overview.getByRole('button',{name:'مراجعة النتيجة الرسمية'})
        if(role==='admin'){
          await reviewButton.click()
          await expect(overview.getByText(/المعدل الرسمي للفصل/)).toBeVisible()
          await expect(overview.getByRole('link',{name:'فتح شاشة المصادقة الإدارية الحالية'})).toHaveAttribute('href','/?view=admin&tab=certs')
          reviewCurrent=false;await reviewButton.click()
          await expect(overview.getByText(/لم تعد التوصية مطابقة/)).toBeVisible()
          await expect(overview.getByText(/المعدل الرسمي للفصل/)).toHaveCount(0)
        }else await expect(reviewButton).toHaveCount(0)
        await overview.getByLabel('نطاق المتابعة').selectOption('waiting')
        await expect(overview.getByText(/طالب نتيجة الفصل/)).toHaveCount(0)

        await expect(overview.getByLabel('نوع الإجراء').locator('option[value="LEARNING_COHORT_CREATED"]')).toHaveCount(0)
        await overview.getByRole('tab',{name:'التقارير والسجل الرقابي'}).click()
        await expect(overview.getByRole('heading',{name:'التقارير والسجل الرقابي'})).toBeVisible()
        await overview.getByLabel('نوع الإجراء').selectOption('LEARNING_COHORT_CREATED')
        await expect(overview.getByText(/لا توجد إجراءات موثّقة/)).toBeVisible()
        await overview.getByRole('tab',{name:'المراسلات',exact:true}).click()
        await expect(overview.getByRole('button',{name:'طالب مراسلة تجريبي (طلب TEST-238-B)',exact:true})).toBeVisible()
        await overview.getByRole('button',{name:'طالب مراسلة تجريبي (طلب TEST-238-A)',exact:true}).click()
        await expect(overview.getByRole('heading',{name:'طالب مراسلة تجريبي (طلب TEST-238-A)',exact:true})).toBeVisible()
        await expect(overview.getByText('لا توجد رسائل في المحادثة.')).toBeVisible()
        await expect(overview.getByRole('button',{name:'إرسال إلى الطالب المحدد'})).toBeDisabled()
        // No message is posted from the synthetic browser acceptance.
        // The existing academic workspace is not remounted on section switch.
        await overview.getByRole('tab',{name:'الاختبارات والتقييمات'}).click()
        await expect(overview.getByText(/عناصر المعرفة: 5/)).toBeVisible()
      }
      for(const width of [320,390,430,1348]){
        await page.setViewportSize({width,height:844})
        await assertNoPageHorizontalOverflow(page,'flexible-'+role+'-'+width)
        if(role!=='student'){
          const overview=page.getByRole('region',{name:'ملف المتابعة المشترك'})
          for(const tab of ['الخطة','الدفعات والطلاب والمحاضرون','متابعة اللقاءات','الكتب والمواد','متابعة الحضور والغياب','الاختبارات والتقييمات','المراسلات','القرارات والاعتمادات','التقارير والسجل الرقابي']){
            await overview.getByRole('tab',{name:tab,exact:true}).click()
            await assertNoPageHorizontalOverflow(page,'flexible-'+role+'-'+width+'-'+tab)
            await assertMobileFormControlsFit(page,'#root','flexible-'+role+'-'+width+'-'+tab)
          }
        }
        report.push({role,width,ok:true})
      }
      await page.setViewportSize({width:390,height:844})
      await testInfo.attach('flexible-'+role+'-390',{body:await page.screenshot({fullPage:true}),contentType:'image/png'})
    }
    for(const width of [320,390,1348]){
      await page.setViewportSize({width,height:844})
      await page.goto(origin+'/lectures')
      const opener=page.getByRole('button',{name:'محاضرة جديدة'})
      const dialog=page.getByRole('dialog',{name:'محاضرة جديدة'})
      await opener.click()
      await expect(dialog).toBeVisible()
      await dialog.getByPlaceholder('عنوان المحاضرة').fill('مسودة لا تُحفظ')
      await dialog.getByRole('button',{name:'إلغاء',exact:true}).click()
      await expect(dialog).toHaveCount(0)
      await opener.click()
      await expect(dialog.getByPlaceholder('عنوان المحاضرة')).toHaveValue('')
      await dialog.getByRole('button',{name:'Close',exact:true}).click()
      await expect(dialog).toHaveCount(0)
      await opener.click()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await opener.click()
      await dialog.getByPlaceholder('عنوان المحاضرة').fill('محاضرة اختبار '+width)
      const programSelect=dialog.getByRole('combobox').filter({has:page.locator('option[value="fixture-program"]')})
      const audienceSelect=dialog.getByRole('combobox',{name:'نطاق المحاضرة / الفيديو'})
      await programSelect.selectOption(plan.programId)
      await expect(audienceSelect.locator('option[value="active"]')).toHaveCount(1)
      await audienceSelect.selectOption('active')
      if(width===390){
        await programSelect.selectOption('other-program')
        await expect.poll(()=>Boolean(releaseSecondOptions)).toBe(true)
        await expect(audienceSelect.locator('option[value="active"]')).toHaveCount(0)
        await expect(audienceSelect).toHaveValue('')
        await programSelect.selectOption(plan.programId)
        await expect(audienceSelect.locator('option[value="active"]')).toHaveCount(1)
        const late=page.waitForResponse(r=>r.url().includes('lecture-options?programId=other-program'))
        releaseSecondOptions?.()
        await late
        await expect(audienceSelect.locator('option[value="other-cohort"]')).toHaveCount(0)
        await expect(audienceSelect).toHaveValue('')
      }
      await dialog.locator('input[type="date"]').first().fill('2026-12-31')
      await dialog.getByRole('combobox').filter({has:page.locator('option[value="RECORDED_ONLY"]')}).selectOption('RECORDED_ONLY')
      const create=dialog.getByRole('button',{name:'إنشاء',exact:true})
      const before=createAttempts
      failNextCreate=true
      await create.click()
      await expect(create).toBeEnabled()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByPlaceholder('عنوان المحاضرة')).toHaveValue('محاضرة اختبار '+width)
      expect(createAttempts).toBe(before+1)
      await create.evaluate(button=>{
        const submit=button as HTMLButtonElement
        submit.click()
        submit.click()
      })
      await expect(dialog).toHaveCount(0)
      expect(createAttempts).toBe(before+2)
      await expect(opener).toBeVisible()
      await opener.click()
      await expect(dialog.getByPlaceholder('عنوان المحاضرة')).toHaveValue('')
      await dialog.getByRole('button',{name:'إلغاء',exact:true}).click()
      await expect(dialog).toHaveCount(0)
      if(width!==320){
        const videoOpener=page.getByRole('button',{name:'إضافة فيديو',exact:true}).first()
        const videoDialog=page.getByRole('dialog',{name:'إضافة فيديو (مسودة)'})
        const videoTitle=videoDialog.locator('input').first()
        const videoUrl=videoDialog.getByPlaceholder('https://...')
        const videoProgram=videoDialog.getByRole('combobox').filter({has:page.locator('option[value="fixture-program"]')})
        const videoAudience=videoDialog.getByRole('combobox',{name:'نطاق المحاضرة / الفيديو'})
        const cancelVideo=videoDialog.getByRole('button',{name:'إلغاء',exact:true})
        const oldUrl='https://media.example.test/sample.mp4'
        await videoOpener.click()
        await expect(videoProgram).toHaveValue(plan.programId)
        await videoTitle.fill('فيديو لم يُحفظ')
        await videoUrl.fill(oldUrl)
        await videoAudience.selectOption('active')
        const rejected=page.waitForResponse(r=>r.url().endsWith('/api/admin/lectures/videos')&&r.status()===400)
        const saveVideo=videoDialog.getByRole('button',{name:'إضافة كمسودة'})
        await saveVideo.click()
        await rejected
        await expect(saveVideo).toBeEnabled()
        await expect(videoTitle).toHaveValue('فيديو لم يُحفظ')
        await expect(videoUrl).toHaveValue(oldUrl)
        await expect(videoAudience).toHaveValue('active')
        await cancelVideo.click()
        await expect(videoDialog).toHaveCount(0)
        await videoOpener.click()
        await expect(videoProgram).toHaveValue(plan.programId)
        await expect(videoTitle).toHaveValue('')
        await expect(videoUrl).toHaveValue('')
        await expect(videoAudience).toHaveValue('')
        await videoTitle.fill('عنوان وضع الرفع')
        await videoDialog.getByRole('button',{name:'برفع ملف'}).click()
        await videoDialog.locator('input[type="file"]').setInputFiles({name:'synthetic.mp4',mimeType:'video/mp4',buffer:Buffer.from('fixture')})
        const begin=videoDialog.getByRole('button',{name:'بدء الرفع'})
        uploadMock.finish=undefined
        const failedInit=page.waitForResponse(r=>r.url().endsWith('/upload/init')&&r.status()===503)
        await begin.click()
        await expect.poll(()=>Boolean(uploadMock.finish)).toBe(true)
        await videoDialog.getByRole('button',{name:'Close',exact:true}).click()
        await page.keyboard.press('Escape')
        await expect(videoDialog).toBeVisible()
        releaseVideoInit()
        await failedInit
        await expect(begin).toBeEnabled()
        await expect(videoTitle).toHaveValue('عنوان وضع الرفع')
        await expect(videoDialog.locator('input[type="file"]')).toHaveValue(/synthetic\.mp4$/)
        await videoDialog.getByRole('button',{name:'Close',exact:true}).click()
        await expect(videoDialog).toHaveCount(0)
        await videoOpener.click()
        await expect(videoTitle).toHaveValue('')
        await expect(videoUrl).toBeVisible()
        await videoDialog.getByRole('button',{name:'برفع ملف'}).click()
        await expect(videoDialog.locator('input[type="file"]')).toHaveValue('')
        await expect(videoDialog.getByRole('button',{name:'بدء الرفع'})).toBeDisabled()
        await page.keyboard.press('Escape')
        await expect(videoDialog).toHaveCount(0)
      }
      await testInfo.attach('lecture-dialog-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'})
    }
    for(const width of [390,1348]){
      await page.setViewportSize({width,height:844})
      await page.goto(origin+'/my-lectures')
      await expect(page.getByRole('region',{name:'ملخص حضوري'})).toContainText('حضور مؤكّد: 1 · غياب مؤكّد: 1')
      for(const label of ['حضور مؤكّد','غياب مؤكّد','محاولة انضمام، لم يُؤكّد الحضور','لا يوجد سجل حضور مؤكّد'])
        await expect(page.getByText(label,{exact:true})).toHaveCount(1)
    }
    role='supervisor';await page.setViewportSize({width:390,height:844});await page.goto(origin+'/supervisor')
    await page.getByRole('button',{name:title+' — خطة معتمدة'}).click()
    const policyPanel=page.getByRole('region',{name:'اقتراح سياسة التدريس'})
    await policyPanel.getByRole('button',{name:'تقديم اقتراح للسياسة'}).click()
    await policyPanel.getByLabel('نمط التدريس المقترح').selectOption('HUMAN_LED')
    await policyPanel.getByLabel('سياسة المواد المقترحة').selectOption('MIXED')
    await expect(policyPanel.getByRole('button',{name:'إرسال اقتراح السياسة'})).toBeDisabled()
    await policyPanel.getByLabel('سبب الاقتراح',{exact:true}).fill('تدرج المواد المقترح')
    await policyPanel.getByRole('button',{name:'إرسال اقتراح السياسة'}).click()
    await expect(policyPanel.getByText(/بانتظار القرار/)).toBeVisible()
    await expect(policyPanel.getByText(/المعمول به عند الاقتراح: تعليم مدمج، محتوى تدريجي/)).toBeVisible()
    role='admin';await page.setViewportSize({width:1348,height:844});await page.goto(origin+'/admin')
    await page.getByRole('button',{name:title+' — خطة معتمدة'}).click()
    await expect(policyPanel.getByText(/لا يمكن اعتماد تغيير السياسة على الخطة القائمة/)).toBeVisible()
    const policyChoice=policyPanel.getByRole('combobox',{name:'القرار على الاقتراح',exact:true})
    await expect(policyChoice.locator('option[value="APPROVED"]')).toHaveAttribute('disabled','')
    await expect(policyChoice.locator('option[value="REJECTED"]')).not.toHaveAttribute('disabled',/.*/)
    await policyChoice.selectOption('RETURNED')
    await policyPanel.getByLabel('سبب القرار على الاقتراح').fill('وضّح توزيع المواد')
    await policyPanel.getByRole('button',{name:'تسجيل قرار السياسة'}).click()
    await expect(policyPanel.getByText(/أعيد للتعديل · إصدار الأساس 3/)).toBeVisible()
    await expect(policyPanel.getByText(/وضّح توزيع المواد/)).toBeVisible()
    expect(savedLectures).toBe(3)
    expect(errors).toEqual([])
    expect(unexpected).toEqual([])
    expect(report).toHaveLength(12)
    console.log('FLEXIBLE_BROWSER_ACCEPTANCE: '+JSON.stringify(report))
    await testInfo.attach('flexible-browser-report',{body:JSON.stringify(report,null,2),contentType:'application/json'})
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

