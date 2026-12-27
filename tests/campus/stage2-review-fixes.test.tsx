import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')

function runLectureRoomClientSandbox() {
  const src = readFileSync(path.join(ROOT, 'public/lecture-room-client.js'), 'utf8')
  const postedMessages: unknown[] = []
  const listeners = new Map<string, (...args: any[]) => void>()
  const clickHandlers = new Map<string, (ev: any) => void>()
  let leaveMeetingCalls = 0

  const makeEl = (id: string, attrs: Record<string, string> = {}) => ({
    id,
    hidden: false,
    disabled: false,
    textContent: '',
    getAttribute: (name: string) => attrs[name] ?? null,
    addEventListener: (ev: string, fn: (e: any) => void) => {
      if (ev === 'click') clickHandlers.set(id, fn)
    },
  })

  const elements: Record<string, ReturnType<typeof makeEl>> = {
    'academy-room': makeEl('academy-room'),
    'academy-room-status': makeEl('academy-room-status'),
    'academy-room-join': makeEl('academy-room-join'),
    'academy-room-reload': makeEl('academy-room-reload'),
    'academy-room-leave': makeEl('academy-room-leave', { href: '/dashboard?tab=lectures' }),
  }
  elements['academy-room-reload'].hidden = true

  let initCfg: any = null
  let joinCfg: any = null
  const mockZoomMtg = {
    preLoadWasm() {},
    prepareWebSDK() {},
    i18n: { load: () => Promise.resolve() },
    inMeetingServiceListener(name: string, cb: (...args: any[]) => void) {
      listeners.set(name, cb)
    },
    init(cfg: any) {
      initCfg = cfg
      cfg.success?.()
    },
    join(cfg: any) {
      joinCfg = cfg
      cfg.success?.()
    },
    leaveMeeting(cfg?: any) {
      leaveMeetingCalls++
      cfg?.success?.()
    },
  }

  const windowListeners = new Map<string, ((ev: any) => void)[]>()
  const fakeParent = {
    postMessage(msg: unknown) {
      postedMessages.push(msg)
    },
  }
  const fakeWindow: any = {
    location: {
      pathname: '/lecture-room/sess-review-1',
      origin: 'https://academy.test',
      replace() {},
      reload() {},
    },
    parent: fakeParent,
    crossOriginIsolated: false,
    ZoomMtg: mockZoomMtg,
    addEventListener(ev: string, fn: (e: any) => void) {
      windowListeners.set(ev, [...(windowListeners.get(ev) ?? []), fn])
    },
  }

  const fakeDocument = {
    getElementById: (id: string) => elements[id] ?? null,
    createElement: () => ({
      src: '',
      async: false,
      onload: null as null | (() => void),
      onerror: null as null | (() => void),
      remove() {},
    }),
    head: {
      appendChild(script: any) {
        queueMicrotask(() => script.onload?.())
      },
    },
  }

  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      zoomSdk: {
        signature: 'sig',
        sdkKey: 'key',
        meetingNumber: '12345678901',
        userName: 'Student',
        password: 'pw',
      },
    }),
  })

  const sandbox: any = {
    window: fakeWindow,
    document: fakeDocument,
    fetch: fakeFetch,
    URL,
    AbortController,
    Map,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  vm.runInNewContext(src, sandbox)

  return {
    elements,
    postedMessages,
    listeners,
    clickHandlers,
    getLeaveMeetingCalls: () => leaveMeetingCalls,
    getInitCfg: () => initCfg,
    getJoinCfg: () => joinCfg,
    triggerStart: async () => {
      clickHandlers.get('academy-room-join')?.({ preventDefault() {} })
      for (let i = 0; i < 20; i++) await Promise.resolve()
      await new Promise((r) => setTimeout(r, 15))
    },
    triggerLeave: async () => {
      clickHandlers.get('academy-room-leave')?.({ preventDefault() {} })
      for (let i = 0; i < 10; i++) await Promise.resolve()
      await new Promise((r) => setTimeout(r, 10))
    },
  }
}

describe('Queen Review Targeted Fixes (3 points)', () => {
  test('Point 1: assignmentStatusMeta never judges availability from opensAt/dueAt alone', async () => {
    const { assignmentStatusMeta } = await import('../../src/components/campus/StudyNotebookDecor')
    const now = Date.parse('2027-01-15T12:00:00Z')

    // Past dueAt, future opensAt, and inside-window dates MUST NOT claim متاح للتسليم / غير متاح بعد / انتهى الموعد
    for (const item of [
      { opensAt: '2027-01-01T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'PUBLISHED', draft: { scope: 's1' } },
      { opensAt: '2027-01-20T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'PUBLISHED', draft: { scope: 's2' } },
      { dueAt: '2027-01-10T10:00:00Z', status: 'PUBLISHED', draft: { scope: 's3' } },
    ]) {
      const meta = assignmentStatusMeta(item, now)
      expect(meta.code).toBe('pending')
      expect(meta.label).toBe('معلّق · لم يُسلَّم بعد')
      expect(meta.label).not.toContain('متاح للتسليم')
      expect(meta.label).not.toContain('غير متاح بعد')
      expect(meta.label).not.toContain('انتهى الموعد')
    }

    // Explicitly unavailable / unpublished or missing draft (prompt hidden) must NOT claim open
    expect(
      assignmentStatusMeta(
        { opensAt: '2027-01-01T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'DRAFT' },
        now,
      ),
    ).toMatchObject({ code: 'unavailable' })

    expect(
      assignmentStatusMeta(
        { opensAt: '2027-01-01T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'PUBLISHED', draft: undefined },
        now,
      ),
    ).toMatchObject({ code: 'unavailable' })
  })

  test('Point 2: exam status pills agree strictly with official available action, not merely STARTED or canResume', async () => {
    const { unitExamOfficialStatus, semesterExamOfficialStatus } = await import('../../src/components/campus/ExamSeatStatus')

    // STARTED unit exam whose official summary requires appeal (window ended) or has no resume action MUST NOT show جارٍ
    expect(
      unitExamOfficialStatus({
        examListState: 'STARTED',
        examSummary: { detail: 'انتهت نافذة الوحدة — قدّم التماس إعادة فتح', action: 'appeal' },
        progression: { open: true },
      }),
    ).toMatchObject({ code: 'unavailable', label: 'غير متاح' })

    expect(
      unitExamOfficialStatus({
        examListState: 'STARTED',
        examSummary: { detail: 'التسجيل مقفول مؤقتًا' },
        progression: { open: true },
      }),
    ).toMatchObject({ code: 'unavailable', label: 'غير متاح' })

    // When examSummary is absent and examListState is STARTED, CampusExam renders "متابعة المحاولة"
    // regardless of progression.open — the pill MUST NOT contradict the rendered action.
    expect(
      unitExamOfficialStatus({
        examListState: 'STARTED',
        progression: { open: false },
      }),
    ).toMatchObject({ code: 'active', label: 'جارٍ' })

    // Official resume action still shows جارٍ
    expect(
      unitExamOfficialStatus({
        examListState: 'STARTED',
        examSummary: { detail: 'محاولة جارية', action: 'resume' },
        progression: { open: true },
      }),
    ).toMatchObject({ code: 'active', label: 'جارٍ' })

    // Semester exam with periodEnded=true MUST NOT show انتهى when official resume/open action is ready in CampusExam
    expect(
      semesterExamOfficialStatus({
        id: 'sem-period-ended-can-resume',
        title: 'امتحان الفصل الأول',
        semester: 1,
        decisionBrief: {
          decision: { status: 'NONE' },
          periodEnded: true,
          periodEndAt: '2027-01-01T00:00:00Z',
          examTaken: false,
          pendingCount: 0,
          provisionalAverage: null,
          units: { total: 1, graded: 1, missingTitles: [] },
          assignments: { total: 1, submitted: 1, missingTitles: [] },
        },
        progression: { open: true },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: true },
        activityWindow: { open: false, canResume: true },
      }),
    ).toMatchObject({ code: 'active', label: 'جارٍ' })

    expect(
      semesterExamOfficialStatus({
        id: 'sem-period-ended-closed',
        title: 'امتحان الفصل الأول',
        semester: 1,
        decisionBrief: {
          decision: { status: 'NONE' },
          periodEnded: true,
          periodEndAt: '2027-01-01T00:00:00Z',
          examTaken: false,
          pendingCount: 0,
          provisionalAverage: null,
          units: { total: 1, graded: 1, missingTitles: [] },
          assignments: { total: 1, submitted: 1, missingTitles: [] },
        },
        progression: { open: true },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: true },
        activityWindow: { open: false, canResume: false },
      }),
    ).toMatchObject({ code: 'ended', label: 'انتهى' })

    // Semester exam with canResume=true but blocked by tuition/progression/readiness MUST NOT show جارٍ
    expect(
      semesterExamOfficialStatus({
        id: 'sem-blocked-tuition',
        title: 'امتحان الفصل الأول',
        semester: 1,
        progression: { open: true },
        tuitionGate: { allowed: false, message: 'استكمل الرسوم' },
        readiness: { readyMarked: true },
        activityWindow: { open: false, canResume: true },
      }),
    ).toMatchObject({ code: 'unavailable', label: 'غير متاح' })

    expect(
      semesterExamOfficialStatus({
        id: 'sem-blocked-ready',
        title: 'امتحان الفصل الأول',
        semester: 1,
        progression: { open: true },
        tuitionGate: { allowed: true },
        readiness: { readyMarked: false },
        activityWindow: { open: false, canResume: true },
      }),
    ).toMatchObject({ code: 'unavailable', label: 'غير متاح' })

    // Verify rendered CampusExam HTML: pill + activeCount match the actual rendered actions
    const React = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { CampusExam } = await import('../../src/components/campus/CampusExam')
    const html = renderToStaticMarkup(
      React.createElement(CampusExam, {
        refresh: () => {},
        data: {
          program: { id: 'prog-1', titleAr: 'برنامج الشريعة' },
          enrollmentId: '',
          decisionActive: true,
          semesterExams: [
            {
              id: 'sem-resume-1',
              title: 'امتحان الفصل الأول',
              semester: 1,
              decisionBrief: {
                decision: { status: 'NONE' },
                periodEnded: true,
                periodEndAt: null,
                examTaken: false,
                pendingCount: 0,
                provisionalAverage: null,
                units: { total: 1, graded: 1, missingTitles: [] },
                assignments: { total: 0, submitted: 0, missingTitles: [] },
              },
              progression: { open: true },
              tuitionGate: { allowed: true },
              readiness: { readyMarked: true },
              activityWindow: { open: false, canResume: true },
            },
          ],
          units: [
            {
              id: 'u-no-summary',
              title: 'الوحدة الأولى',
              examId: 'ex-u1',
              semester: 1,
              examListState: 'STARTED',
              progression: { open: false },
            },
            {
              id: 'u-appeal',
              title: 'الوحدة الثانية',
              examId: 'ex-u2',
              semester: 1,
              examListState: 'STARTED',
              examSummary: { detail: 'انتهت النافذة', action: 'appeal' },
              progression: { open: true },
            },
          ],
        },
      }),
    )
    expect(html).toContain('محاولات جارية: 2')
    expect(html).toContain('امتحان الفصل · امتحان الفصل الأول')
    expect(html).toContain('متابعة المحاولة · الوحدة الأولى')
    expect(html.match(/data-exam-status="active"/g)?.length).toBe(2)
    expect(html.match(/data-exam-status="unavailable"/g)?.length).toBe(1)
    expect(html).not.toContain('data-exam-status="ended"')
  })

  test('Point 3: lecture-room-client ignores stale attempt waiting/status events and preserves SDK cleanup reference after disconnect', async () => {
    const sim = runLectureRoomClientSandbox()
    await sim.triggerStart()

    // Waiting & connected fire normally for the active attempt
    sim.listeners.get('onUserIsInWaitingRoom')?.({})
    sim.listeners.get('onMeetingStatus')?.({ status: 2 })
    expect(sim.postedMessages.map((m: any) => m.state)).toEqual(['waiting', 'connected'])

    // Disconnect (status === 3) restores room UI and records disconnected
    sim.listeners.get('onMeetingStatus')?.({ status: 3 })
    expect(sim.elements['academy-room'].hidden).toBe(false)
    expect(sim.elements['academy-room-reload'].hidden).toBe(false)
    expect(sim.postedMessages.map((m: any) => m.state)).toEqual(['waiting', 'connected', 'disconnected'])

    // Stale events from this already-disconnected attempt MUST NOT emit waiting/connected/reconnecting
    sim.listeners.get('onUserIsInWaitingRoom')?.({})
    sim.listeners.get('onMeetingStatus')?.({ status: 2 })
    sim.listeners.get('onMeetingStatus')?.({ status: 4 })
    expect(sim.postedMessages.map((m: any) => m.state)).toEqual(['waiting', 'connected', 'disconnected'])

    // Leaving after status 3 MUST still invoke sdk.leaveMeeting via preserved cleanup reference, then post 'left'
    await sim.triggerLeave()
    expect(sim.getLeaveMeetingCalls()).toBe(1)
    expect(sim.postedMessages.map((m: any) => m.state)).toEqual(['waiting', 'connected', 'disconnected', 'left'])

    // Late waiting event after leave MUST NOT emit any campusStatus
    sim.listeners.get('onUserIsInWaitingRoom')?.({})
    expect(sim.postedMessages.map((m: any) => m.state)).toEqual(['waiting', 'connected', 'disconnected', 'left'])
  })
})
