import { readFileSync } from 'fs'
import { join } from 'path'
import {
  hasPendingPlatformChatHandoffDetailsPrompt,
  looksLikePlatformChatHandoffDetails,
  wantsPlatformChatHumanSupport,
  wantsHumanSupport,
} from '../src/lib/human-handoff'

function file(path: string) {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function occurrences(text: string, needle: string) {
  return text.split(needle).length - 1
}

function testSupervisorsApiAndUi() {
  const route = file('src/app/api/admin/supervisors/route.ts')
  assert(route.includes('export async function GET'), 'supervisors route must implement GET')
  assert(route.includes('export async function POST'), 'supervisors route must implement POST')
  assert(route.includes('export async function PATCH'), 'supervisors route must implement PATCH')
  assert(occurrences(route, 'requireAdmin()') >= 3, 'supervisors route must require admin for every verb')
  assert(route.includes('supervisedAdmissions'), 'supervisors list must include supervisedCount from supervisedAdmissions')
  assert(route.includes('hashPassword(password)'), 'supervisor create/reset must hash passwords with auth hashPassword')
  assert(route.includes('db.session.deleteMany({ where: { userId: id } })'), 'supervisor password reset/revoke must delete sessions')
  assert(route.includes('SUPERVISOR_HAS_STUDENTS'), 'supervisor revoke must be blocked when students are assigned')

  const ui = file('src/components/aact/AdminSupervisors.tsx')
  assert(occurrences(ui, '/api/admin/supervisors') >= 3, 'AdminSupervisors must use the dedicated supervisors API')
  assert(ui.includes('useAdminActionDialog') && ui.includes('confirmAction'), 'AdminSupervisors must confirm before supervisor revocation')
}

function testApprovedOnlyExamAssembly() {
  const policy = file('src/lib/unit-exam-policy.ts')
  assert(policy.includes('const selected = approved.slice(0, target)'), 'unit exam policy must select approved questions only')
  assert(policy.includes('currentEligibleCount: approved.length'), 'unit exam eligible count must be approved-only')

  const unitRoute = file('src/app/api/admin/unit-exams/generate/route.ts')
  assert(unitRoute.includes('في ${scoped.selection.pendingReviewCount} أسئلة بانتظار المراجعة'), 'unit exam shortage message must expose pending review count')
  assert(unitRoute.includes('const reviewRequired = false'), 'unit exams must not mark approved-only rebuilds as requiring review')
  assert(unitRoute.includes("const examStatus = reviewRequired ? 'DRAFT' : 'READY'"), 'unit exam ready/draft contract must stay explicit for approved-only rebuilds')

  const assembly = file('src/lib/program-exam-assembly.ts')
  assert(assembly.includes("item.status !== 'APPROVED'"), 'program exam qualified items must be approved-only')
  assert(assembly.includes("status: 'APPROVED'"), 'program exam candidate query must use APPROVED status')
  assert(assembly.includes("status: 'PENDING_REVIEW'"), 'program exam assembly must count pending-review questions for messaging')
  assert(assembly.includes("programId: exam.programId, status: 'PENDING_REVIEW'"), 'pending-review count must cover the program without SOURCE_GROUNDED filtering')
  assert(assembly.includes('في ${pendingReviewTotal} أسئلة بانتظار المراجعة'), 'program exam shortage message must include pending review count')
}

function testQuestionVerifierUsesOriginalBookChunk() {
  const job = file('src/lib/question-bank-job.ts')
  assert(job.includes('originalChunkText'), 'question-bank job must carry original BookChunk text')
  assert(job.includes('BookChunk #'), 'verifier source must include BookChunk number')
  assert(job.includes('originalChunkPageStart'), 'verifier source must include page metadata')
  assert(job.includes('db.bookChunk.findMany'), 'question-bank job must fetch original BookChunk rows')
  assert(job.includes('text: verifierSourceText(item)'), 'question verifier must receive original chunk source text')
  assert(job.includes("if (!original) return ''"), 'question verifier must not fall back to excerpt/summary when original BookChunk is missing')
  assert(job.includes("verificationReason: 'لا يوجد مقطع أصلي'"), 'questions without original BookChunk must remain pending review with an explicit reason')
  assert(job.includes("ORIGINAL_CHUNK_MISSING"), 'missing original BookChunk questions must be flagged for human review')

  const verifier = file('src/lib/question-verifier.ts')
  const literalEvidence = file('src/lib/evidence-validator.ts')
  assert(verifier.includes('validateLiteralEvidence'), 'question verifier must still call the literal evidence validator')
  assert(literalEvidence.includes('normalizeArabic'), 'literal evidence validator must retain Arabic normalization')
}

function testNoAcademicFallbacks() {
  const assessment = file('src/lib/supervisor-assessment-ai.ts')
  assert(assessment.includes("AI_UNAVAILABLE_MESSAGE = 'المساعد غير متاح حالياً، حاول بعد قليل'"), 'supervisor assessment must define explicit unavailable message')
  assert(!assessment.includes('fallbackQuestions('), 'supervisor assessment must not generate local fallback questions')
  assert(assessment.includes("code = 'AI_UNAVAILABLE'"), 'supervisor assessment unavailable errors must be machine-readable')

  const supervisorRoute = file('src/app/api/supervisor/assessments/route.ts')
  assert(supervisorRoute.includes("code: 'AI_UNAVAILABLE'"), 'supervisor route must return AI_UNAVAILABLE instead of academic fallback content')

  const defense = file('src/app/api/defense/route.ts')
  const advisory = file('src/components/aact/ManagedDefenseVoicePanel.tsx')
  assert(!defense.includes('function fallbackLiveIntervention') && !defense.includes('textAiComplete'), 'legacy defense must not use academic fallback or AI evaluation')
  assert(defense.includes("code: 'HUMAN_DEFENSE_REQUIRED'"), 'legacy independent examiner actions must be explicitly denied')
  assert(!defense.includes('مداخلة المستشار الذكي: سمعت إجابتك'), 'defense route must not keep canned academic intervention text')
  assert(advisory.includes('المستشار الصوتي غير متاح') && advisory.includes('دون أي أثر على التقييم'), 'optional voice failure must be explicit and must not affect human evaluation')
}

function testIncompleteDefenseNeedsReview() {
  const rubric = file('src/lib/defense-member-rubric.ts')
  const evaluation = file('src/app/api/defense/evaluations/route.ts')
  const lifecycle = file('src/app/api/defense/lifecycle/route.ts')
  const advisory = file('src/components/aact/ManagedDefenseVoicePanel.tsx')
  const room = file('src/components/aact/DefenseRoom.tsx')
  assert(rubric.includes('{ requireAllCriteria: true }') && rubric.includes('Object.keys(raw).length !== memberCriteria.length'), 'human evaluation must require every criterion, not message count')
  assert(rubric.includes('rows.length !== expected.length') && evaluation.includes('!aggregate || body.expectedScore !== aggregate.score'), 'incomplete human assessment must not be approved or rebalanced')
  assert(!lifecycle.includes('aiScore:') && !evaluation.includes('aiScore:'), 'human lifecycle and evaluation must not assign automatic AI marks')
  assert(advisory.includes('if (!beginPrivateVoice())') && advisory.includes('endPrivateVoice?.()'), 'private voice must require public microphone isolation and release the lock on stop')
  assert(room.includes('if (privateVoiceLock.current) return') && room.includes('disabled={privateVoiceActive}') && room.includes('beginPrivateVoice={beginPrivateVoice}'), 'room must prevent unmuting the public microphone during private consultation')
  assert(advisory.includes('120_000') && advisory.includes('dispose(item)'), 'optional voice must stop on timeout and dispose its independent resources')
  assert(room.includes("m.role === 'AI_QUESTION_PUBLIC'") && room.includes('<PublicDefenseQuestionPlayback'), 'only the public approved question may be played in the room')
}

function testExamErrorWiring() {
  const store = file('src/lib/store.ts')
  assert(store.includes('status?: number') && store.includes('code?: string'), 'api() errors must preserve status and code')
  assert(store.includes('err.status = res.status') && store.includes('err.code ='), 'api() must populate structured error fields')

  const detail = file('src/app/api/program-exam/detail/route.ts')
  assert(detail.includes("code: 'PENDING_PAYMENT'") || detail.includes("code: tuitionGate.code"), 'program exam detail must expose payment code')
  assert(detail.includes("code: 'ALREADY_PASSED'"), 'program exam detail must expose already-passed code')
  assert(detail.includes("code: 'ATTEMPT_EXPIRED'"), 'program exam detail must expose expired attempt code')

  const submit = file('src/app/api/program-exam/submit/route.ts')
  assert(submit.includes("code: 'ATTEMPT_EXPIRED'"), 'program exam submit must expose expired attempt code')

  const examView = file('src/components/aact/ExamView.tsx')
  assert(examView.includes('SEM1_REQUIRED'), 'ExamView must show a clear SEM1_REQUIRED message')
  assert(examView.includes('EXAM_NOT_READY_MARKED'), 'ExamView must show a clear EXAM_NOT_READY_MARKED message')
  assert(examView.includes("tab: 'payments'"), 'ExamView must navigate payment errors to payments')
  assert(examView.includes("tab: 'results'"), 'ExamView must navigate passed/expired attempts to results')
  assert(examView.includes('انتهت المحاولة وحُسبت صفر'), 'ExamView must show the exact expired-attempt message')
  assert(examView.includes('submittedRef.current = true'), 'ExamView must lock submission after expired attempt')
}

function testAdminAndApplyWiring() {
  const reps = file('src/components/aact/AdminRepresentativesTab.tsx')
  assert(reps.includes('تأكيد حذف ملف الممثل'), 'representative file deletion must require confirmation')
  assert(reps.includes('تأكيد رفض ملف الممثل'), 'representative file rejection must require confirmation')

  const extras = file('src/components/aact/AdminExtras.tsx')
  assert(extras.includes('disabled={busy} onClick={() => reprocessThesis(t)}'), 'AdminExtras reprocess button must be disabled while busy')
  assert(extras.includes('disabled={busy} onClick={() => thesisAction'), 'AdminExtras card approval/revision buttons must be disabled while busy')

  const apply = file('src/components/aact/ApplyView.tsx')
  assert(occurrences(apply, "fetch('/api/settings'") === 1, 'ApplyView must fetch /api/settings only once')
  assert(apply.includes('resolveAdmissionRequiredDocuments'), 'ApplyView must use shared required-document policy')

  const admissionRoute = file('src/app/api/admissions/route.ts')
  assert(admissionRoute.includes('resolveAdmissionRequiredDocuments'), 'admissions route must use shared required-document policy')
}

function testFailedBookReadRetry() {
  const books = file('src/components/aact/AdminBooks.tsx')
  assert(books.includes("job?.status === 'FAILED'"), 'AdminBooks must detect failed book read jobs')
  const pollStart = books.indexOf("if (workspaceTab !== 'knowledge') return\n    const timer = setInterval")
  const pollEnd = books.indexOf('    }, 5000)', pollStart)
  assert(pollStart >= 0 && pollEnd > pollStart, 'AdminBooks must retain the background polling loop')
  const polling = books.slice(pollStart, pollEnd)
  assert(polling.includes("if (job?.status === 'FAILED') continue"), 'terminal book failures must require a manual retry')
  assert(!polling.includes("method: 'POST'") && !polling.includes('retry-failed-chunks'), 'polling must never restart terminal book failures')
  assert(polling.includes("['QUEUED', 'RUNNING', 'PAUSED'].includes(job.status)"), 'non-terminal queued/paused jobs must continue in the background')
  assert(books.includes('إعادة محاولة قراءة الكتاب'), 'failed book read jobs must expose a manual retry button')
  assert(books.includes('retry-failed-chunks'), 'failed chunk retry path must remain available')
}

function testAlborihiProviderWiring() {
  const textAi = file('src/lib/text-ai.ts')
  assert(textAi.includes("| 'ALBORIHI'"), 'Text AI provider union must include Alborihi')
  assert(textAi.includes("ALBORIHI_DEFAULT_BASE_URL = 'https://alborihi-ai.com/api/public/dev/v1'"), 'Alborihi default base URL must match the documented public dev API')
  assert(textAi.includes("provider === 'ALBORIHI'"), 'Alborihi must have provider-specific catalog handling')
  assert(textAi.includes("case 'ALBORIHI': return s.alborihiBaseUrl ? (s.alborihiKeys || []) : []"), 'Alborihi keys must be routed through providerKeys with a base URL guard')

  const systemRoute = file('src/app/api/admin/system/route.ts')
  assert(systemRoute.includes('ALBORIHI_API_KEYS'), 'Admin system route must expose Alborihi API keys')
  assert(systemRoute.includes('ALBORIHI_BASE_URL'), 'Admin system route must expose Alborihi base URL')

  const settings = file('src/lib/settings.ts')
  assert(!settings.includes('AI_TEXT_PROVIDER'), 'Default public settings must not include AI_TEXT_PROVIDER')
  assert(!settings.includes('AI_ROUTER_POLICY'), 'Default public settings must not include AI_ROUTER_POLICY')

  const env = file('.env.example')
  assert(env.includes('AACT_SECRETS_KEY'), '.env.example must document the admin-secret encryption key')
  assert(env.includes('ALBORIHI_API_KEYS'), '.env.example must document Alborihi keys')
  assert(env.includes('ALBORIHI_BASE_URL="https://alborihi-ai.com/api/public/dev/v1"'), '.env.example must document Alborihi base URL')
  assert(env.includes('ALBORIHI_PROVIDER_TIMEOUT_MS="120000"'), '.env.example must document Alborihi timeout')

  const settingsRoute = file('src/app/api/settings/route.ts')
  assert(settingsRoute.includes('ENCRYPTED_TEXT_AI_SECRET_SETTING_RE'), 'settings route must encrypt external AI secrets saved from the admin UI')
  assert(settingsRoute.includes('ALBORIHI'), 'settings route encryption allowlist must include Alborihi')
}

function testOfficialAccreditationProgramsNavigation() {
  const accreditation = file('src/app/accreditation/page.tsx')
  const standalone = file('src/app/programs/ProgramsStandaloneClient.tsx')
  const shell = file('src/components/aact/Shell.tsx')
  const home = file('src/components/aact/AppShellClient.tsx')
  const appRoutes = file('src/lib/app-routes.ts')

  assert(accreditation.includes('<Link href="/programs"'), 'official accreditation must still link to public programs')
  assert(shell.includes("navigate('home')"), 'the shared header home action must remain available')
  assert(standalone.includes("fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })"), 'standalone programs must recover the existing HttpOnly session')
  assert(standalone.includes('{sessionReady && <Header />}'), 'header must not show a misleading login button before the session check')
  assert(standalone.includes('!sessionReady ? (') && standalone.includes("effectiveView === 'programs' && <ProgramsView />"), 'programs must mount only after restoring the user session to avoid loading the public catalog for a logged-in student')
  const programsView = file('src/components/aact/ProgramsView.tsx')
  assert(programsView.includes('const d = user') && programsView.includes("'/api/programs?summary=1'"), 'student program catalog must continue selecting the authenticated endpoint')
  assert(standalone.includes("if (!routeReady || supportedProgramViews.has(view)) return"), 'supported public views must not reload')
  assert(standalone.includes('window.location.reload()'), 'home/dashboard navigation must hand off to their actual Next page without manual refresh')
  assert(standalone.includes('setRouteReady(true)'), 'initial programs page hydration must not trigger a reload loop')
  assert(standalone.includes("const effectiveView = !routeReady && view === 'home' ? 'programs' : view"), 'programs fallback is permitted only during initial standalone route hydration')
  assert(!standalone.includes("const effectiveView = view === 'home' ? 'programs' : view"), 'after hydration, home must not silently remain on the programs page')
  assert(home.includes("effectiveView === 'home' && <HomeView />"), 'main page must remain the canonical home renderer')
  assert(home.includes("effectiveView === 'dashboard' && <DashboardView />"), 'main page must render an authenticated student dashboard')
  assert(appRoutes.includes("home: '/'") && appRoutes.includes("dashboard: '/dashboard'"), 'home and student routes must remain distinct')
}

function testInPlatformAcademicRequestNeverCreatesUnwantedHandoff() {
  const academic = 'اريد ملخص بسيط عن ادارة الموارد البشرية مع شرح مسار اهداف البرنامج'
  const otherAcademic = 'أريد شرح إدارة المشاريع وطريقة دراسة المواد'
  assert(!wantsPlatformChatHumanSupport(academic), 'student screenshot: academic summary must not request administration')
  assert(!wantsPlatformChatHumanSupport(otherAcademic), 'generic إدارة in an academic question is not a human target')
  assert(!looksLikePlatformChatHandoffDetails(academic), 'long academic request without a question mark is not contact details')

  const oldConversation = [
    { role: 'user', content: 'اريد التواصل مع الادارة بشأن طلب سابق' },
    { role: 'assistant', content: 'تم استلام طلبك وتحويله لفريق الإدارة. وصلنا اسمك وموضوعك، وسيتواصل معك موظف مختص.' },
  ]
  assert(!hasPendingPlatformChatHandoffDetailsPrompt(oldConversation), 'an old handoff confirmation never opens a new details prompt')
  assert(wantsPlatformChatHumanSupport('أريد التواصل مع الإدارة بخصوص التسجيل'), 'explicit human contact remains available')
  assert(wantsPlatformChatHumanSupport('بدي موظف احكي معه'), 'explicit staff request remains available')
  assert(wantsHumanSupport('أريد التواصل مع الإدارة بخصوص التسجيل'), 'existing shared/WhatsApp handoff logic remains unchanged')

  const explicitPrompt = [{ role: 'assistant', content: 'رجاء اكتب اسمك وموضوعك حتى نستطيع التواصل معك' }]
  assert(hasPendingPlatformChatHandoffDetailsPrompt(explicitPrompt), 'assistant question for name and topic opens details step')
  assert(looksLikePlatformChatHandoffDetails('اسمي محمد وموضوعي طلب القبول'), 'explicit name and topic remain accepted')
  assert(!looksLikePlatformChatHandoffDetails('أريد ملخصًا لبرنامج الإدارة مع شرح الأهداف'), 'academic request must not be treated as details even after a real prompt')

  const chatRoute = file('src/app/api/chat/route.ts')
  assert(chatRoute.includes('hasPendingPlatformChatHandoffDetailsPrompt(orderedMessages)'), 'platform chat must check the assistant prompt, not an old user request')
  assert(occurrences(chatRoute, 'looksLikePlatformChatHandoffDetails(userText)') === 2, 'text-stream and voice/non-stream must use safe detail detection')
  assert(occurrences(chatRoute, 'wantsPlatformChatHumanSupport(userText)') === 2, 'text-stream and voice/non-stream must gate admin writes on explicit intent')
  assert(!chatRoute.includes('wantsHumanSupport(userText)'), 'platform chat must not use generic إدارة word matching')
}

testInPlatformAcademicRequestNeverCreatesUnwantedHandoff()
testOfficialAccreditationProgramsNavigation()
testSupervisorsApiAndUi()
testApprovedOnlyExamAssembly()
testQuestionVerifierUsesOriginalBookChunk()
testNoAcademicFallbacks()
testIncompleteDefenseNeedsReview()
testExamErrorWiring()
testAdminAndApplyWiring()
testFailedBookReadRetry()
testAlborihiProviderWiring()

console.log('✓ ai/ui wiring behavioral checks passed')


// U18: opt-in real Chromium acceptance test; the existing static suite stays intact.
// Run with AACT_DIALOG_BROWSER=1 bun scripts/test-ai-ui-wiring.ts.
async function testAdminActionDialogInBrowser() {
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs')
  const { chromium } = await import('@playwright/test')
  const { default: postcss } = await import('postcss')
  const { default: tailwind } = await import('@tailwindcss/postcss')
  const dir = mkdtempSync(join(process.cwd(), '.dialog-browser-'))
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    const entry = join(dir, 'fixture.tsx')
    writeFileSync(entry, `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useAdminActionDialog } from '../src/components/aact/AdminActionDialog'
      function Fixture() {
        const actions = useAdminActionDialog()
        const [result, setResult] = useState('pending')
        const open = async (kind) => {
          setResult('pending')
          const description = kind === 'short' ? 'سطر أول\\nسطر ثانٍ' : Array.from({ length: 20 }, (_, i) => 'الصفحة ' + (i + 1) + ': تعذرت قراءة النص؛ راجع الصفحة الأصلية قبل اعتماد الفهرس.').join('\\n')
          const options = { title: 'مراجعة الفهرس', description, confirmLabel: 'اعتماد', cancelLabel: 'رفض' }
          const value = kind === 'prompt' ? await actions.promptAction({ ...options, required: true, multiline: true }) : await actions.confirmAction(options)
          setResult(String(value))
        }
        return <><button onClick={() => open('long')}>long</button><button onClick={() => open('short')}>short</button><button onClick={() => open('prompt')}>prompt</button><output>{result}</output>{actions.dialog}</>
      }
      createRoot(document.getElementById('root')).render(<Fixture />)
    `)
    const bundle = await Bun.build({ entrypoints: [entry], target: 'browser', outdir: join(dir, 'dist') })
    assert(bundle.success, `dialog fixture build failed: ${bundle.logs.join('\n')}`)
    const js = await bundle.outputs.find((o) => o.path.endsWith('.js'))!.text()
    const css = await postcss([tailwind({ base: process.cwd() })]).process(file('src/app/globals.css'), { from: join(process.cwd(), 'src/app/globals.css') })
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/fixture.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } })
      if (path === '/fixture.css') return new Response(css.css, { headers: { 'content-type': 'text/css' } })
      return new Response('<!doctype html><html lang="ar" dir="rtl"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>', { headers: { 'content-type': 'text/html' } })
    } })
    browser = await chromium.launch({ headless: true })
    mkdirSync('test-results/admin-dialog', { recursive: true })
    for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(`http://127.0.0.1:${server.port}`)
      for (const kind of ['long', 'short', 'prompt']) {
        for (const decision of ['اعتماد', 'رفض']) {
          await page.getByRole('button', { name: kind, exact: true }).click()
          const dialog = page.getByRole('dialog')
          await dialog.waitFor({ state: 'visible' })
          await page.waitForTimeout(250) // Allow the real Radix/Tailwind entry animation to finish.
          const metrics = await dialog.evaluate((el) => {
            const r = el.getBoundingClientRect()
            const body = el.querySelector('.overflow-y-auto') as HTMLElement
            return { top: r.top, bottom: r.bottom, height: r.height, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, dir: getComputedStyle(el).direction }
          })
          assert(metrics.top >= 0 && metrics.bottom <= viewport.height, `${kind}: dialog exceeds viewport`)
          assert(metrics.dir === 'rtl', 'dialog must remain RTL')
          if (kind === 'short') assert(metrics.height < 500, 'short dialog must not expand to viewport height')
          else {
            assert(metrics.scrollHeight > metrics.clientHeight, 'long report must scroll internally')
            await dialog.locator('.overflow-y-auto').evaluate((el) => { el.scrollTop = el.scrollHeight })
            assert(await dialog.locator('.overflow-y-auto').evaluate((el) => el.scrollTop > 0), 'report did not scroll')
          }
          if (kind === 'prompt' && decision === 'اعتماد') await dialog.locator('textarea').fill('تمت مراجعة الصفحات')
          for (const name of ['اعتماد', 'رفض']) {
            const visibleAndHit = await dialog.getByRole('button', { name, exact: true }).evaluate((el) => {
              const r = el.getBoundingClientRect()
              const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
              return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && !!hit && el.contains(hit)
            })
            assert(visibleAndHit, `${viewport.width}/${kind}: ${name} is clipped or covered`)
          }
          await page.screenshot({ path: `test-results/admin-dialog/${viewport.width}-${kind}-${decision === 'اعتماد' ? 'confirm' : 'cancel'}.png` })
          const scrollBefore = await page.evaluate(() => window.scrollY)
          await dialog.getByRole('button', { name: decision, exact: true }).click()
          await dialog.waitFor({ state: 'detached' })
          const expected = kind === 'prompt' ? (decision === 'اعتماد' ? 'تمت مراجعة الصفحات' : 'null') : String(decision === 'اعتماد')
          assert(await page.locator('output').textContent() === expected, 'dialog resolved the wrong result')
          assert(await page.evaluate(() => window.scrollY) === scrollBefore, 'button click scrolled the document')
          console.log(`U18 PASS ${viewport.width}x${viewport.height} ${kind} ${decision}: ${JSON.stringify(metrics)}`)
        }
      }
      assert(errors.length === 0, `browser errors: ${errors.join('; ')}`)
      await page.close()
    }
    console.log('U18_BROWSER: ALL 12 SCENARIOS PASSED (real component, CSS, Chromium)')
  } finally {
    await browser?.close()
    server?.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
}

// Real DashboardView + browser interactions, with a deterministic, isolated HTTP
// fixture. Other dashboard tabs are outside this test and intentionally stubbed.
// No production session, database, or network writes are used.
async function testStudentProgramNavigationInBrowser() {
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs')
  const { chromium, expect } = await import('@playwright/test')
  const { default: postcss } = await import('postcss')
  const { default: tailwind } = await import('@tailwindcss/postcss')
  const dir = mkdtempSync(join(process.cwd(), '.student-browser-'))
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    const entry = join(dir, 'fixture.tsx')
    writeFileSync(entry, `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { DashboardView } from '../src/components/aact/DashboardView'
      import { useAppStore } from '../src/lib/store'
      useAppStore.setState({ user: { id: 'qa-student', name: 'طالب الاختبار محمد أحمد عبدالرحمن الطويل', email: 'qa@example.invalid', role: 'STUDENT' }, authChecked: true, view: 'dashboard', activeProgramId: 'active' })
      createRoot(document.getElementById('root')).render(<DashboardView />)
    `)
    const bundle = await Bun.build({
      entrypoints: [entry], target: 'browser', outdir: join(dir, 'dist'),
      plugins: [{
        name: 'student-browser-unrelated-tabs',
        setup(build) {
          // The standalone fixture has no Next app router. Render the actual
          // link destination as an anchor and verify its visibility below.
          build.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'next/link', namespace: 'fixture-link' }))
          build.onLoad({ filter: /.*/, namespace: 'fixture-link' }, () => ({
            contents: "export default 'a'",
            loader: 'js',
          }))
          build.onResolve({ filter: /^@\/components\/aact\/(DashboardExtras|StudentSupervisionTab|StudentAdminMessages|StudentLectures|StudentGuideVideoTab)$/ }, args => ({ path: args.path, namespace: 'unrelated-tabs' }))
          build.onLoad({ filter: /.*/, namespace: 'unrelated-tabs' }, () => ({
            contents: 'export const PaymentsTab = () => null; export const ThesisTab = () => null; export const CertificatesTab = () => null; export const TranscriptTab = () => null; export const StudentSupervisionTab = () => null; export const StudentAdminMessages = () => null; export const StudentLectures = () => null; export const StudentGuideVideoTab = ({ introText }) => introText;',
            loader: 'js',
          }))
        },
      }],
    })
    assert(bundle.success, `student fixture build failed: ${bundle.logs.join('\n')}`)
    const js = await bundle.outputs.find(o => o.path.endsWith('.js'))!.text()
    const css = await postcss([tailwind({ base: process.cwd() })]).process(file('src/app/globals.css'), { from: join(process.cwd(), 'src/app/globals.css') })
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/fixture.js') return new Response(js, { headers: { 'content-type': 'text/javascript' } })
      if (path === '/fixture.css') return new Response(css.css, { headers: { 'content-type': 'text/css' } })
      if (path.startsWith('/api/')) return new Response('Unexpected unmocked request', { status: 500 })
      return new Response('<!doctype html><html lang="ar" dir="rtl"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>', { headers: { 'content-type': 'text/html' } })
    } })
    browser = await chromium.launch({ headless: true })
    mkdirSync('test-results/student-program-browser', { recursive: true })
    for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' })
      page.setDefaultTimeout(15_000)
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      const titles: Record<string, string> = { active: 'QA Active Program', expired: 'QA Expired Program', graduated: 'QA Graduated Program' }
      const statuses: Record<string, string> = { active: 'ACTIVE', expired: 'EXPIRED', graduated: 'CERTIFIED' }
      const archiveModes: Record<string, string | null> = { active: null, expired: 'EXPIRED', graduated: 'GRADUATED' }
      const programs = Object.keys(titles).map(id => ({
        id, slug: id, titleAr: titles[id], description: 'QA', category: 'DIPLOMA', hours: 60,
        books: [], units: [], assignments: [], exams: [],
        curriculumReadiness: { status: 'APPROVED', registrationStatus: 'OPEN', approved: true },
      }))
      const progress = (id: string) => ({
        enrollmentId: 'enr-' + id, archiveMode: archiveModes[id], status: statuses[id],
        program: programs.find(p => p.id === id), finalScore: 74, progress: id === 'active' ? 25 : 100,
        units: [], completedUnits: [], semesterExams: [], decisionActive: false,
      })
      const row = (id: string, kind: 'UNIT' | 'SEMESTER', title: string, canAppeal: boolean) => ({
        id, kind, title, unitTitle: kind === 'UNIT' ? 'QA Unit' : null, semester: 1, score: 74,
        submittedAt: null, status: 'NONE', response: null as string | null, canAppeal,
        unavailableReason: canAppeal ? null : 'أُصدرت شهادة البرنامج',
      })
      const history = {
        active: [row('a-sem', 'SEMESTER', 'QA Active Grade', true)],
        expired: [row('e-sem', 'SEMESTER', 'QA Expired Semester Grade', true), row('e-unit', 'UNIT', 'QA Expired Unit Grade', true)],
        graduated: [row('g-sem', 'SEMESTER', 'QA Graduated Grade', false)],
      }
      const posted: { path: string; attemptId: string; reason: string }[] = []
      let releaseHistory!: () => void
      const delayedHistory = new Promise<void>(resolve => { releaseHistory = resolve })
      let releaseAssignments!: () => void
      const delayedAssignments = new Promise<void>(resolve => { releaseAssignments = resolve })
      let releaseProgress!: () => void
      const delayedProgress = new Promise<void>(resolve => { releaseProgress = resolve })
      let releaseGuide!: () => void
      const delayedGuide = new Promise<void>(resolve => { releaseGuide = resolve })
      let holdGuide = true
      let holdArchiveSwitch = false
      let releaseArchiveSwitch!: () => void
      const delayedArchiveSwitch = new Promise<void>(resolve => { releaseArchiveSwitch = resolve })
      const renewalRequests: { id: string; enrollmentId: string; semester: null; status: string; requestedDays: number; reason: string }[] = []
      let holdHistory = true
      let holdAssignments = true
      let holdProgress = false
      let remainingStudyDays = 50
      await page.route('**/api/**', async route => {
        const url = new URL(route.request().url())
        const path = url.pathname
        const id = url.searchParams.get('programId') || 'active'
        const json = async (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
        if (path === '/api/payments' && url.search === '?scope=trainer-access' && route.request().method() === 'GET') {
          return json({ hasTrainerPortal: viewport.width === 1280 })
        }
        if (path === '/api/programs') return json({ programs: programs.filter(p => p.id === 'active') })
        if (path === '/api/my/enrollments') return json({ enrollments: programs.map(p => ({ id: 'enr-' + p.id, programId: p.id, status: statuses[p.id], certificateNo: p.id === 'graduated' ? 'QA-CERT' : null, program: p })) })
        if (path === '/api/progress') {
          if (id === 'expired' && holdArchiveSwitch) { holdArchiveSwitch = false; await delayedArchiveSwitch }
          if (id === 'active' && holdProgress) { holdProgress = false; await delayedProgress }
          return json(progress(id))
        }
        if (path === '/api/assignments') {
          if (id === 'active' && holdAssignments) { holdAssignments = false; await delayedAssignments }
          return json({ assignments: [{ id: 'assignment-' + id, programId: id, title: 'QA assignment ' + id, semester: 1, submitted: true, submission: { status: 'GRADED', score: 81 } }] })
        }
        if (path === '/api/study-guides') return json({ guides: [] })
        if (path === '/api/study-schedule') return json({ items: [] })
        if (path === '/api/student/reminders') {
          const enrollmentId = url.searchParams.get('enrollmentId')
          const reminders = enrollmentId === 'enr-active' ? [{
            enrollmentId, programId: 'active', programTitle: titles.active, status: 'ACTIVE',
            maxDays: 90, deadlineAt: new Date(Date.now() + remainingStudyDays * 86400000).toISOString(),
            daysLeft: remainingStudyDays, pending: [], renewableSemesters: [], canRenewProgram: true,
          }] : []
          return json({ reminders, requests: renewalRequests.filter(r => r.enrollmentId === enrollmentId) })
        }
        if (path === '/api/student/extension-requests' && route.request().method() === 'POST') {
          const body = route.request().postDataJSON()
          assert(body.enrollmentId === 'enr-active' && body.semester === null && body.requestedDays === 7, 'incorrect early extension scope or days')
          const request = { id: 'renewal-1', status: 'PENDING', ...body }
          renewalRequests.push(request)
          return json({ ok: true, request })
        }
        if (path === '/api/mercy') return json({ requests: [], eligible: [] })
        if (path === '/api/chat') return json({ messages: [] })
        if (path === '/api/my/academic-memory') return json({ memory: null })
        if (path === '/api/my/micro-credentials') return json({ earned: [], available: [] })
        if (path === '/api/my/dashboard-summary') return json(null)
        // The original student-navigation fixture contains only traditional
        // enrollments. The additive cohort endpoint is empty for these users.
        if (path === '/api/my/learning-cohorts') return json({ cohorts: [] })
        if (path === '/api/service-deliverables') return json({ deliverables: [] })
        if (path === '/api/my/guide-video') {
          if (url.searchParams.get('programId') !== 'active') return json({}, 404)
          if (holdGuide) { holdGuide = false; await delayedGuide }
          return json({ guide: { introText: 'QA selected program guide', videoUrl: 'https://example.invalid/guide.mp4' } })
        }
        if (path === '/api/my/lectures') return json({}, 404)
        if (path === '/api/program-exam/appeal' || path === '/api/unit-exam/appeal') {
          if (route.request().method() === 'POST') {
            const body = route.request().postDataJSON()
            const attempt = history.expired.find(item => item.id === body.attemptId)
            assert(attempt && attempt.canAppeal, 'appeal submission must target an eligible expired-program attempt')
            assert(path === (attempt!.kind === 'UNIT' ? '/api/unit-exam/appeal' : '/api/program-exam/appeal'), 'wrong grade appeal endpoint')
            assert(typeof body.reason === 'string' && body.reason.length >= 10, 'appeal reason missing')
            posted.push({ path, ...body })
            attempt!.status = 'PENDING'
            attempt!.canAppeal = false
            return json({ ok: true })
          }
          if (id === 'active' && holdHistory) { holdHistory = false; await delayedHistory }
          return json({ attempts: history[id as keyof typeof history] || [] })
        }
        errors.push('Unexpected API: ' + path)
        return json({ error: 'Unexpected fixture request' }, 500)
      })
      const programButton = (id: string) => page.locator('button[aria-pressed]').filter({ hasText: titles[id] })
      const panel = page.getByRole('region', { name: 'مراجعة درجات الامتحانات' })
      const expand = () => panel.getByRole('button', { name: 'نتائج الامتحانات والاعتراضات' }).click()
      const tabSelector = page.locator('select[aria-label="القائمة الكاملة لتبويبات بوابة الطالب"]')
      const guideOption = tabSelector.locator('option[value="guide"]')
      const celebration = page.getByRole('region', { name: 'تهنئة التخرج' })
      const assertDashboardGeometry = async (label: string) => {
        const hero = page.getByTestId('student-dashboard-hero')
        await expect(hero).toBeVisible()
        const metrics = await page.evaluate(() => {
          const root = document.querySelector<HTMLElement>('[data-testid="student-dashboard-layout"]')!
          const hero = document.querySelector<HTMLElement>('[data-testid="student-dashboard-hero"]')!
          const welcome = document.querySelector<HTMLElement>('[data-testid="student-dashboard-welcome"]')!
          const progress = document.querySelector<HTMLElement>('[data-testid="student-dashboard-progress"]')!
          const nav = document.querySelector<HTMLElement>('aside[aria-label="قائمة خدمات بوابة الطالب"]')!
          const dropdown = document.querySelector<HTMLElement>('select[aria-label="القائمة الكاملة لتبويبات بوابة الطالب"]')!
          const size = (el: HTMLElement) => {
            const style = getComputedStyle(el)
            return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
          }
          const h = hero.getBoundingClientRect()
          const w = welcome.getBoundingClientRect()
          const p = progress.getBoundingClientRect()
          const fits = (r: DOMRect) => r.left >= h.left - 2 && r.right <= h.right + 2 && r.top >= h.top - 2 && r.bottom <= h.bottom + 2
          const horizontal = Math.abs(w.top - p.top) < Math.max(w.height, p.height) && (w.right <= p.left + 2 || p.right <= w.left + 2)
          const stacked = p.top >= w.bottom - 2 || w.top >= p.bottom - 2
          return {
            viewport: innerWidth, content: size(root), heroContent: size(hero), welcomeWidth: w.width, progressWidth: p.width,
            containerName: getComputedStyle(root).containerName, heroContainer: getComputedStyle(hero).containerName,
            fits: fits(w) && fits(p), horizontal, stacked,
            overflow: Math.max(welcome.scrollWidth - welcome.clientWidth, progress.scrollWidth - progress.clientWidth),
            navigationVisible: nav.getClientRects().length > 0,
            dropdownVisible: dropdown.getClientRects().length > 0,
          }
        })
        assert(metrics.containerName === 'dashboard' && metrics.heroContainer === 'student-hero', label + ': container CSS missing')
        assert(metrics.fits && metrics.overflow <= 2 && metrics.welcomeWidth >= 180 && metrics.progressWidth >= 180, label + ': compressed or clipped welcome/progress: ' + JSON.stringify(metrics))
        assert(metrics.heroContent >= 600 ? metrics.horizontal : metrics.stacked, label + ': wrong hero columns: ' + JSON.stringify(metrics))
        assert(metrics.navigationVisible === (metrics.content >= 1100) && metrics.dropdownVisible !== metrics.navigationVisible, label + ': navigation lost or duplicated: ' + JSON.stringify(metrics))
        console.log('STUDENT_DASHBOARD_GEOMETRY PASS ' + label + ': ' + JSON.stringify(metrics))
      }
      try {
        const firstGuideRequest = page.waitForRequest(r => r.url().includes('/api/my/guide-video?programId=active'))
        await page.goto(`http://127.0.0.1:${server.port}/student`)
        await expect(programButton('active')).toHaveAttribute('aria-pressed', 'true')
        await expect(programButton('graduated')).toContainText('خريج')
        await expect(celebration).toHaveCount(0)
        const trainerLink = page.getByRole('link', { name: 'بوابة المدرّب' })
        if (viewport.width === 1280) await expect(trainerLink).toHaveAttribute('href', '/trainer')
        else await expect(trainerLink).toHaveCount(0)
        await assertDashboardGeometry('active-' + viewport.width)
        await expect(page.getByText('رقم الشهادة سيصدر تلقائياً', { exact: false })).toHaveCount(0)
        const firstHistoryRequest = page.waitForRequest(r => r.url().includes('/api/program-exam/appeal?programId=active'))
        await expand()
        await firstHistoryRequest
        await firstGuideRequest

        // Switch while both old grade history and old assignments are in flight.
        await programButton('expired').click()
        await expect(programButton('expired')).toHaveAttribute('aria-pressed', 'true')
        await expect(celebration).toHaveCount(0)
        const staleGuideResponse = page.waitForResponse(r => r.url().includes('/api/my/guide-video?programId=active'))
        releaseGuide()
        await staleGuideResponse
        await expect(guideOption).toHaveCount(0)
        await expect(page.getByText('QA assignment expired', { exact: false })).toBeVisible()
        await expand()
        await expect(panel.getByText('QA Expired Semester Grade', { exact: false })).toBeVisible()
        const oldHistoryResponse = page.waitForResponse(r => r.url().includes('/api/program-exam/appeal?programId=active'))
        releaseHistory()
        releaseAssignments()
        await oldHistoryResponse
        await expect(panel.getByText('QA Active Grade', { exact: false })).toHaveCount(0)
        await expect(page.getByText('QA assignment active', { exact: false })).toHaveCount(0)

        for (const [label, title] of [['اعتراض على درجة الفصل', 'QA Expired Semester Grade'], ['التماس مراجعة درجة الوحدة', 'QA Expired Unit Grade']]) {
          const attemptRow = panel.locator('article').filter({ hasText: title })
          await attemptRow.getByRole('button', { name: label }).click()
          await expect(attemptRow.getByRole('button', { name: 'إرسال طلب المراجعة' })).toBeDisabled()
          await attemptRow.getByRole('textbox', { name: 'سبب الاعتراض على الدرجة' }).fill('طلب مراجعة الدرجة التجريبية')
          await attemptRow.getByRole('button', { name: 'إرسال طلب المراجعة' }).click()
          await expect(attemptRow.getByText('طلب المراجعة قيد الدراسة')).toBeVisible()
          await expect(panel.getByRole('button', { name: 'تحديث النتائج' })).toBeEnabled()
        }
        assert(posted.length === 2 && posted[0].attemptId === 'e-sem' && posted[1].attemptId === 'e-unit', 'wrong or duplicate appeal submission')
        history.expired[0].status = 'REVIEWED'
        history.expired[0].response = 'QA reviewer response'
        await panel.getByRole('button', { name: 'تحديث النتائج' }).click()
        await expect(panel.getByText('QA reviewer response', { exact: false })).toBeVisible()
        assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2 && [...el.querySelectorAll('button, textarea')].every(c => { const r = c.getBoundingClientRect(); return r.left >= -2 && r.right <= innerWidth + 2 })), 'appeal controls overflow viewport')
        await page.screenshot({ path: `test-results/student-program-browser/${viewport.width}-expired.png` })

        // A slow request to open the active program must not win over a later
        // click on the graduated program.
        holdProgress = true
        const slowRequest = page.waitForRequest(r => r.url().includes('/api/progress?programId=active'))
        await programButton('active').click()
        await slowRequest
        await programButton('graduated').click()
        await expect(programButton('graduated')).toHaveAttribute('aria-pressed', 'true')
        const slowResponse = page.waitForResponse(r => r.url().includes('/api/progress?programId=active'))
        releaseProgress()
        await slowResponse
        await expand()
        await expect(panel.getByText('QA Graduated Grade', { exact: false })).toBeVisible()
        await expect(panel.getByText('أُصدرت شهادة البرنامج')).toBeVisible()
        await expect(panel.getByRole('button', { name: 'اعتراض على درجة الفصل' })).toHaveCount(0)
        await expect(panel.getByText('QA Expired Semester Grade', { exact: false })).toHaveCount(0)
        await expect(programButton('graduated')).toHaveAttribute('aria-pressed', 'true')
        await expect(celebration.getByRole('heading', { name: 'مبروك التخرج!' })).toBeVisible()
        const celebrationStyle = await celebration.getByRole('heading').evaluate(el => {
          const style = getComputedStyle(el)
          return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) }
        })
        assert(celebrationStyle.size >= 30 && celebrationStyle.weight >= 700, 'graduation title is not large and bold')
        await expect(celebration.getByText('QA Graduated Program', { exact: false })).toBeVisible()
        await assertDashboardGeometry('graduated-' + viewport.width)
        // Simulate laptops, zoomed browser windows, and a narrow host area inside
        // an otherwise wide browser. Viewport-only breakpoint tests miss this.
        if (viewport.width === 1280) {
          for (const scenario of [{ width: 1024, host: 1024 }, { width: 1280, host: 950 }, { width: 1366, host: 1366 }, { width: 1366, host: 940 }, { width: 1440, host: 1100 }, { width: 1920, host: 1560 }]) {
            await page.setViewportSize({ width: scenario.width, height: 800 })
            await page.locator('#root').evaluate((el, host) => { el.style.width = host + 'px'; el.style.maxWidth = '100%'; el.style.marginInline = 'auto' }, scenario.host)
            await assertDashboardGeometry(scenario.width + '-host-' + scenario.host)
            await expect(celebration.getByRole('heading', { name: 'مبروك التخرج!' })).toBeVisible()
            await page.evaluate(() => window.scrollTo(0, 0))
            await page.screenshot({ path: 'test-results/student-program-browser/layout-' + scenario.width + '-' + scenario.host + '.png' })
          }
          await page.setViewportSize(viewport)
          await page.locator('#root').evaluate(el => { el.style.width = ''; el.style.maxWidth = ''; el.style.marginInline = '' })
        }
        await celebration.getByRole('button', { name: 'شهاداتي', exact: true }).click()
        await expect(tabSelector).toHaveValue('certs')
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('aact:dashboard-tab', { detail: { tab: 'programs' } })))
        await expect(tabSelector).toHaveValue('programs')
        await page.screenshot({ path: `test-results/student-program-browser/${viewport.width}-graduated.png` })

        await programButton('active').click()
        await expect(programButton('active')).toHaveAttribute('aria-pressed', 'true')
        await expect(celebration).toHaveCount(0)
        await expand()
        await expect(panel.getByText('QA Active Grade', { exact: false })).toBeVisible()
        await expect(panel.getByText('QA Graduated Grade', { exact: false })).toHaveCount(0)
        await expect(guideOption).toHaveCount(1)
        const earlyExtension = page.getByRole('region', { name: 'طلب تمديد البرنامج' })
        const renewal = page.getByRole('region', { name: 'تمديد أو تجديد البرنامج' })
        const urgentReminder = page.getByRole('alert', { name: 'تذكير دراسي' })
        await expect(earlyExtension.getByRole('button', { name: 'طلب تمديد البرنامج', exact: true })).toBeVisible()
        await expect(renewal).toHaveCount(0)
        await expect(urgentReminder).toHaveCount(0)
        await earlyExtension.getByRole('button', { name: 'طلب تمديد البرنامج', exact: true }).click()
        await expect(earlyExtension.getByPlaceholder('أيام التمديد')).toBeVisible()
        await earlyExtension.getByRole('button', { name: 'إلغاء' }).click()
        await expect(earlyExtension.getByPlaceholder('أيام التمديد')).toHaveCount(0)
        await earlyExtension.getByRole('button', { name: 'طلب تمديد البرنامج', exact: true }).click()
        await earlyExtension.getByPlaceholder('أيام التمديد').fill('7')
        await earlyExtension.getByPlaceholder('سبب مقنع للتمديد...').fill('طلب تمديد دراسي قبل انتهاء المدة')
        await earlyExtension.getByRole('button', { name: 'إرسال الالتماس' }).click()
        await expect(renewal.getByText('طلب تمديد البرنامج (7 يومًا) معلق بانتظار قرار الأدمن.')).toBeVisible()
        await expect(earlyExtension).toHaveCount(0)
        assert(renewalRequests.length === 1, 'early extension must be submitted exactly once')
        // Restore the genuine urgent banner when the actual deadline approaches.
        // Skip autoplay in this test; keep the existing manual voice button.
        await page.evaluate(() => sessionStorage.setItem('reminder-voice-played', new Date().toISOString().slice(0, 10)))
        remainingStudyDays = 5
        await renewal.getByRole('button', { name: 'تحديث حالة البرنامج والالتماسات' }).click()
        await expect(urgentReminder.getByText('تنبيه: باقي 5 أيام', { exact: false })).toBeVisible()
        await expect(urgentReminder.getByRole('button', { name: 'استمع للتذكير' })).toBeVisible()
        await expect(urgentReminder.getByText('طلب تمديد البرنامج (7 يومًا) معلق بانتظار قرار الأدمن.')).toBeVisible()
        await expect(earlyExtension).toHaveCount(0)

        // Select the guide while a program change is in flight. Once the archive
        // is committed, the hidden tab must reset to the programs workspace.
        holdArchiveSwitch = true
        const archiveRequest = page.waitForRequest(r => r.url().includes('/api/progress?programId=expired'))
        await programButton('expired').click()
        await archiveRequest
        await page.evaluate(() => window.dispatchEvent(new CustomEvent('aact:dashboard-tab', { detail: { tab: 'guide' } })))
        await expect(page.getByText('QA selected program guide', { exact: true })).toBeVisible()
        releaseArchiveSwitch()
        await expect(programButton('expired')).toHaveAttribute('aria-pressed', 'true')
        await expect(tabSelector).toHaveValue('programs')
        await expect(guideOption).toHaveCount(0)
        await expect(page.getByText('QA selected program guide', { exact: true })).toHaveCount(0)
        assert(errors.length === 0, `student browser errors: ${errors.join('; ')}`)
        console.log(`STUDENT_PROGRAM_BROWSER PASS ${viewport.width}x${viewport.height}: real DashboardView, delayed program/history requests, both appeal buttons, reviewed response, graduated protection, scoped guide, compact early extension, urgent reminder, responsive geometry, graduation banner`)
      } finally {
        releaseHistory()
        releaseAssignments()
        releaseProgress()
        releaseGuide()
        releaseArchiveSwitch()
        await page.close()
      }
    }
    console.log('STUDENT_PROGRAM_BROWSER: BOTH VIEWPORTS PASSED (mock HTTP, real dashboard and Chromium)')
  } finally {
    await browser?.close()
    server?.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.env.AACT_DIALOG_BROWSER === '1') {
  testAdminActionDialogInBrowser().then(testStudentProgramNavigationInBrowser).catch((error) => { console.error(error); process.exitCode = 1 })
}

