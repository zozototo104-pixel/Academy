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


type FixturePeer = { peerId: string; role: string; name: string }
type FixtureSignal = { id: string; from: string; to: string; type: string; payload: unknown }
function defenseFixture() {
  return {
    peers: new Map<string, FixturePeer>(),
    signals: [] as FixtureSignal[],
    actions: [] as Record<string, unknown>[],
    voiceRequests: [] as Record<string, unknown>[],
  }
}

async function openDefenseFixture(page: Page, role: 'chair' | 'student', room: ReturnType<typeof defenseFixture>) {
  const base = 'https://thesis-supervision.test'
  await page.context().grantPermissions(['camera', 'microphone'], { origin: base })
  await page.addInitScript(() => {
    const media = navigator.mediaDevices
    const acquire = media.getUserMedia.bind(media)
    const NativePeer = window.RTCPeerConnection
    const probe = {
      streams: [] as MediaStream[],
      peers: [] as RTCPeerConnection[],
      hold: false,
      release: null as (() => void) | null,
    }
    Object.assign(window, { defenseMediaProbe: probe })
    media.getUserMedia = async constraints => {
      const stream = await acquire(constraints)
      probe.streams.push(stream)
      if (probe.hold) await new Promise<void>(resolve => { probe.release = resolve })
      return stream
    }
    // Keep real native peer transport and codec processing, but never contact
    // an external ICE service from the disposable component fixture.
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config?: RTCConfiguration) {
        super({ ...config, iceServers: [] })
        probe.peers.push(this)
      }
    }
  })
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== base) return route.abort()
    if (url.pathname === '/defense/' + role) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/fixture.js"></script></html>' })
    if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: bundle })
    if (url.pathname === '/api/webrtc/config') return route.fulfill({ json: { iceServers: [], hasTurn: false } })
    if (url.pathname === '/api/ai/gemini-live/session') {
      room.voiceRequests.push(request.postDataJSON())
      return route.fulfill({ status: 503, json: { error: 'fixture provider unavailable' } })
    }
    if (url.pathname === '/worklets/pcm-capture.js') return route.fulfill({ status: 404, body: '' })
    if (url.pathname !== '/api/defense/room') return route.abort()
    const meta = { managedSession: true, sessionId: 'fixture-session', managedState: 'IN_PROGRESS' }
    if (request.method() === 'GET') {
      const peerId = url.searchParams.get('peerId') || ''
      const signals = room.signals.filter(signal => signal.to === peerId)
      room.signals = room.signals.filter(signal => signal.to !== peerId)
      return route.fulfill({ json: { ...meta, participants: Array.from(room.peers.values()), signals, messages: [],
        advisorScope: role === 'chair' ? { sessionId: 'fixture-session', peerId, committeeRevision: 1, lifecycleRevision: 1 } : null } })
    }
    const body = request.postDataJSON()
    room.actions.push(body)
    if (body.action === 'join') room.peers.set(body.peerId, { peerId: body.peerId, role: role === 'chair' ? 'COMMITTEE' : 'STUDENT', name: role === 'chair' ? 'رئيس الاختبار' : 'طالب الاختبار' })
    if (body.action === 'leave') room.peers.delete(body.peerId)
    if (body.action === 'signal' && room.peers.has(body.to)) room.signals.push({
      id: String(room.actions.length), from: body.peerId, to: body.to, type: body.type, payload: body.payload,
    })
    return route.fulfill({ json: { ...meta, ok: true } })
  })
  await page.goto(base + '/defense/' + role)
  await expect(page.getByRole('button', { name: 'الدخول إلى القاعة', exact: true })).toBeVisible()
}

async function mediaStates(page: Page) {
  return page.evaluate(() => (window as any).defenseMediaProbe.streams.map((stream: MediaStream) =>
    stream.getTracks().map(track => ({ kind: track.kind, state: track.readyState, enabled: track.enabled }))))
}

async function enterDefense(page: Page) {
  await page.getByRole('button', { name: 'الدخول إلى القاعة', exact: true }).click()
  const join = page.getByRole('button', { name: 'انضم إلى القاعة الآن', exact: true })
  await expect(join).toBeEnabled()
  await join.click()
  await expect(page.getByRole('button', { name: 'خروج من القاعة', exact: true })).toBeVisible()
}

async function receivedMedia(page: Page) {
  return page.evaluate(async () => {
    const received = { audio: 0, video: 0 }
    for (const pc of (window as any).defenseMediaProbe.peers as RTCPeerConnection[]) {
      if (pc.connectionState !== 'connected') continue
      const stats = await pc.getStats()
      stats.forEach(report => {
        if (report.type !== 'inbound-rtp' || !report.packetsReceived) return
        const kind = report.kind || report.mediaType
        if (kind === 'audio' || kind === 'video') received[kind] += report.packetsReceived
      })
    }
    return received.audio > 0 && received.video > 0
  })
}

// Playwright worker-scoped launch options must be declared at file scope.
test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } })

test.describe('isolated defense media and optional consultation', () => {

  test('cancelled preview releases devices even after a delayed permission response', async ({ page }) => {
    const room = defenseFixture()
    await openDefenseFixture(page, 'student', room)
    await page.evaluate(() => { (window as any).defenseMediaProbe.hold = true })
    const entry = page.getByRole('button', { name: 'الدخول إلى القاعة', exact: true })
    await entry.click()
    await expect.poll(async () => (await mediaStates(page)).length).toBe(1)
    await expect(page.getByRole('button', { name: 'انضم إلى القاعة الآن' })).toBeDisabled()
    await page.getByRole('button', { name: 'رجوع', exact: true }).click()
    await page.evaluate(() => {
      const probe = (window as any).defenseMediaProbe
      probe.hold = false
      probe.release()
    })
    await expect.poll(async () => (await mediaStates(page))[0].every((t: any) => t.state === 'ended')).toBe(true)
    await expect(entry).toBeVisible()
    await entry.click()
    await expect(page.getByRole('button', { name: 'انضم إلى القاعة الآن' })).toBeEnabled()
    await expect.poll(() => page.locator('video').first().evaluate(video => {
      const stream = (video as HTMLVideoElement).srcObject as MediaStream | null
      return Boolean(stream?.getVideoTracks().some(track => track.readyState === 'live' && track.enabled))
    })).toBe(true)
    await page.getByRole('button', { name: 'الكاميرا تعمل', exact: true }).click()
    await page.getByRole('button', { name: 'الكاميرا موقفة', exact: true }).click()
    await expect.poll(() => page.locator('video').first().evaluate(video => Boolean((video as HTMLVideoElement).srcObject))).toBe(true)
    await page.getByRole('button', { name: 'رجوع', exact: true }).click()
    await expect.poll(async () => (await mediaStates(page)).flat().every((t: any) => t.state === 'ended')).toBe(true)
    expect(room.actions.filter(action => action.action === 'join')).toEqual([])
  })

  test('two browsers exchange native media, rejoin, and keep chair consultation private when provider fails', async ({ page, context }) => {
    test.setTimeout(90000)
    const room = defenseFixture()
    const chair = await context.newPage()
    await openDefenseFixture(page, 'student', room)
    await openDefenseFixture(chair, 'chair', room)
    await enterDefense(page)
    await enterDefense(chair)
    await expect.poll(() => room.peers.size).toBe(2)
    await expect.poll(() => receivedMedia(page), { timeout: 25000 }).toBe(true)
    await expect.poll(() => receivedMedia(chair), { timeout: 25000 }).toBe(true)
    await expect(page.getByText('استشارة صوتية مباشرة اختيارية — رئيس اللجنة فقط', { exact: true })).toHaveCount(0)
    await expect(chair.getByText('استشارة صوتية مباشرة اختيارية — رئيس اللجنة فقط', { exact: true })).toBeVisible()
    await chair.getByRole('checkbox', { name: /أوافق على الاستشارة/ }).check()
    await chair.getByRole('button', { name: /بدء استشارة صوتية/ }).click()
    await expect.poll(() => room.voiceRequests.length, { timeout: 15000 }).toBe(1)
    expect(room.voiceRequests[0]).toMatchObject({ purpose: 'DISCUSSION', thesisId: 'fixture-research', microphoneConfirmed: true,
      managedDefenseScope: { sessionId: 'fixture-session', committeeRevision: 1, lifecycleRevision: 1 } })
    await expect(chair.getByText(/المستشار الصوتي غير متاح|تعذر الاتصال الصوتي/)).toBeVisible()
    await expect(chair.getByRole('button', { name: 'فتح الميكروفون', exact: true })).toBeEnabled()
    const states = await mediaStates(chair)
    expect(states[0].find((track: any) => track.kind === 'audio')?.enabled).toBe(false)
    expect(states.slice(1).flat().every((track: any) => track.state === 'ended')).toBe(true)
    await chair.getByRole('button', { name: 'فتح الميكروفون', exact: true }).click()
    await expect.poll(async () => (await mediaStates(chair))[0].find((track: any) => track.kind === 'audio')?.enabled).toBe(true)
    await chair.getByRole('button', { name: 'خروج من القاعة', exact: true }).click()
    await expect.poll(() => room.peers.size).toBe(1)
    await expect.poll(async () => (await mediaStates(chair)).flat().every((track: any) => track.state === 'ended')).toBe(true)
    await enterDefense(chair)
    await expect.poll(() => room.peers.size).toBe(2)
    await expect.poll(() => receivedMedia(chair), { timeout: 25000 }).toBe(true)
    await chair.getByRole('button', { name: 'خروج من القاعة', exact: true }).click()
    await page.getByRole('button', { name: 'خروج من القاعة', exact: true }).click()
    await expect.poll(() => room.peers.size).toBe(0)
    expect(room.actions.filter(action => action.action === 'publish-advisory')).toEqual([])
    await chair.close()
  })
})
