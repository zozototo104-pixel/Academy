import { describe, expect, test } from 'bun:test'

const desk = await Bun.file('src/components/campus/CampusDesk.tsx').text()
const start = desk.indexOf('async function campusViewer(')
const end = desk.indexOf('export function lectureTiming(', start)
if (start < 0 || end <= start) throw new Error('useVisitData slice not found in CampusDesk.tsx')

const hookSource = new Bun.Transpiler({ loader: 'ts' }).transformSync(
  desk.slice(start, end).replace('export function useVisitData', 'function useVisitData'),
)

type AuthProbe = { id: string; role: string } | null | 'fail' | 'throw'
type ContextStep = {
  status?: number
  throwError?: boolean
  delay?: boolean
  body?: Record<string, unknown>
  viewerHeader?: string | null
}

const guestContext = {
  role: 'GUEST',
  name: null,
  programs: [],
  cards: [
    {
      desk: 'admissions-officer',
      title: 'دبلوم القبول المفتوح',
      detail: 'التسجيل متاح',
      label: 'فتح طلب الالتحاق',
      href: '/apply?program=prog-pub',
      programId: 'prog-pub',
    },
  ],
}

const studentContext = (name = 'طالب خاص', programId = 'prog-private') => ({
  role: 'STUDENT',
  name,
  programs: [{ id: programId, title: 'برنامج خاص', state: 'active', study: true, lectures: false }],
  cards: [{ desk: 'finance-scholarships', title: 'فاتورة خاصة', detail: '180$', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments' }],
})

function mountHook(authQueue: AuthProbe[], contextQueue: ContextStep[]) {
  const states: unknown[] = []
  const refs: Array<{ current: unknown }> = []
  const listeners = new Map<string, () => void>()
  const reads: Array<Promise<boolean>> = []
  let release: (() => void) | undefined
  let effect: () => () => void
  let cleanup: (() => void) | undefined
  let cursor = 0
  let revokeCount = 0

  const browser = {
    hidden: false,
    addEventListener(name: string, listener: () => void) {
      listeners.set(name, listener)
    },
    removeEventListener(name: string) {
      listeners.delete(name)
    },
  }

  const read = async (url: string) => {
    if (url === '/api/auth/me') {
      const next = authQueue.shift()
      if (next === undefined) throw new Error('Unexpected extra /api/auth/me probe')
      if (next === 'throw') throw new TypeError('network down')
      if (next === 'fail') return new Response(null, { status: 503 })
      return Response.json({ user: next })
    }
    if (url !== '/api/campus/context') throw new Error('Unexpected fetch url: ' + url)
    const step = contextQueue.shift()
    if (!step) throw new Error('Unexpected extra /api/campus/context read')
    if (step.delay) {
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    if (step.throwError) throw new TypeError('context network down')
    if (step.status && step.status !== 200) return new Response(null, { status: step.status })
    const headers: Record<string, string> = {}
    if (step.viewerHeader) headers['X-Campus-Viewer'] = step.viewerHeader
    return Response.json(step.body ?? guestContext, { headers })
  }

  const useState = (initial: unknown) => {
    const index = cursor++
    if (!(index in states)) states[index] = initial
    return [
      states[index],
      (value: unknown) => {
        states[index] = typeof value === 'function' ? (value as (prev: unknown) => unknown)(states[index]) : value
      },
    ]
  }
  const useRef = (value: unknown) => (refs[cursor++] ??= { current: value })
  const useEffect = (next: typeof effect) => {
    effect = next
  }

  const build = new Function(
    'useState',
    'useRef',
    'useEffect',
    'retryReadOnReconnect',
    'document',
    'window',
    'fetch',
    'navigator',
    hookSource + '\nreturn useVisitData;',
  )
  const hook = build(
    useState,
    useRef,
    useEffect,
    (cb: () => Promise<boolean>) => reads.push(cb()),
    browser,
    browser,
    read,
    { onLine: true },
  )

  const render = () => {
    cursor = 0
    return hook({ current: null }, () => {
      revokeCount++
    }) as {
      data: Record<string, unknown> | null | undefined
      checkingService: boolean
      dialogueGeneration: number
      retry: () => void
      retryAfterService: () => void
      verifyArrival: (cb: (fresh: unknown) => void) => void
    }
  }
  const run = () => {
    cleanup?.()
    cleanup = effect()
  }

  return {
    render,
    run,
    reads,
    revokeCount: () => revokeCount,
    readyToRelease: () => !!release,
    release: () => {
      if (!release) throw new Error('No delayed read pending')
      const fn = release
      release = undefined
      fn()
    },
  }
}

describe('Visitor dialogue return and identity-boundary revocation in useVisitData', () => {
  test('RED->GREEN: returning from an official service as the same verified GUEST keeps dialogueGeneration and avoids onRevoke', async () => {
    const qa = mountHook([null, null, null, null], [{ body: guestContext }, { body: guestContext, delay: true }])
    qa.render()
    qa.run()
    await qa.reads[0]
    const before = qa.render()
    expect(before.data).toEqual(guestContext)
    expect(qa.revokeCount()).toBe(0)

    before.retryAfterService()
    expect(qa.render().checkingService).toBe(true)
    qa.run()
    for (let i = 0; i < 30 && !qa.readyToRelease(); i++) await Promise.resolve()
    // Must stay mounted while slow context refresh completes for the same GUEST
    expect(qa.render().checkingService).toBe(true)
    expect(qa.render().dialogueGeneration).toBe(before.dialogueGeneration)
    expect(qa.revokeCount()).toBe(0)

    qa.release()
    await qa.reads[1]
    const after = qa.render()
    expect(after.checkingService).toBe(false)
    expect(after.dialogueGeneration).toBe(before.dialogueGeneration)
    expect(qa.revokeCount()).toBe(0)
    expect(after.data).toEqual(guestContext)
  })

  test('GUEST logging in as an authenticated user immediately revokes the prior guest conversation before context loads', async () => {
    const qa = mountHook(
      [null, null, { id: 'stu-1', role: 'STUDENT' }, { id: 'stu-1', role: 'STUDENT' }],
      [
        { body: guestContext },
        { body: studentContext(), viewerHeader: JSON.stringify(['stu-1', 'STUDENT']), delay: true },
      ],
    )
    qa.render()
    qa.run()
    await qa.reads[0]
    const before = qa.render()

    before.retryAfterService()
    qa.render()
    qa.run()
    for (let i = 0; i < 30 && !qa.readyToRelease(); i++) await Promise.resolve()
    expect(qa.render().dialogueGeneration).toBeGreaterThan(before.dialogueGeneration)
    expect(qa.revokeCount()).toBeGreaterThan(0)
    expect(qa.render().data).toBeUndefined()

    qa.release()
    await qa.reads[1]
    const after = qa.render()
    expect(after.checkingService).toBe(false)
    expect(after.data).toEqual(studentContext())
  })

  test('Authenticated STUDENT signing out / session expiring to GUEST immediately revokes and never retains private data', async () => {
    const qa = mountHook(
      [{ id: 'stu-1', role: 'STUDENT' }, { id: 'stu-1', role: 'STUDENT' }, null, null],
      [
        { body: studentContext(), viewerHeader: JSON.stringify(['stu-1', 'STUDENT']) },
        { body: guestContext, delay: true },
      ],
    )
    qa.render()
    qa.run()
    await qa.reads[0]
    const before = qa.render()
    expect(before.data).toEqual(studentContext())

    before.retryAfterService()
    qa.render()
    qa.run()
    for (let i = 0; i < 30 && !qa.readyToRelease(); i++) await Promise.resolve()
    expect(qa.render().dialogueGeneration).toBeGreaterThan(before.dialogueGeneration)
    expect(qa.revokeCount()).toBeGreaterThan(0)
    expect(qa.render().data).toBeUndefined()

    qa.release()
    await qa.reads[1]
    const after = qa.render()
    expect(after.checkingService).toBe(false)
    expect(after.data).toEqual(guestContext)
  })

  test('STUDENT -> DISABLED and GUEST -> DISABLED and DISABLED -> GUEST all revoke strictly', async () => {
    const disabledBody = { role: 'DISABLED', name: 'حساب موقوف', programs: [], cards: guestContext.cards }

    // STUDENT -> DISABLED (getCurrentUser revokes session so /api/auth/me returns null while context returns DISABLED)
    const s2d = mountHook(
      [{ id: 'stu-1', role: 'STUDENT' }, { id: 'stu-1', role: 'STUDENT' }, null, null],
      [
        { body: studentContext(), viewerHeader: JSON.stringify(['stu-1', 'STUDENT']) },
        { body: disabledBody },
      ],
    )
    s2d.render()
    s2d.run()
    await s2d.reads[0]
    const b1 = s2d.render()
    b1.retryAfterService()
    s2d.render()
    s2d.run()
    await s2d.reads[1]
    expect(s2d.render().dialogueGeneration).toBeGreaterThan(b1.dialogueGeneration)
    expect(s2d.render().data).toEqual(disabledBody)

    // GUEST -> DISABLED must revoke, not preserve guest transcript
    const g2d = mountHook([null, null, null, null], [{ body: guestContext }, { body: disabledBody }])
    g2d.render()
    g2d.run()
    await g2d.reads[0]
    const b2 = g2d.render()
    b2.retryAfterService()
    g2d.render()
    g2d.run()
    await g2d.reads[1]
    expect(g2d.render().dialogueGeneration).toBeGreaterThan(b2.dialogueGeneration)
    expect(g2d.revokeCount()).toBeGreaterThan(0)

    // DISABLED -> GUEST must also revoke immediately
    const d2g = mountHook([null, null, null, null], [{ body: disabledBody }, { body: guestContext }])
    d2g.render()
    d2g.run()
    await d2g.reads[0]
    const b3 = d2g.render()
    b3.retryAfterService()
    d2g.render()
    d2g.run()
    await d2g.reads[1]
    expect(d2g.render().dialogueGeneration).toBeGreaterThan(b3.dialogueGeneration)
    expect(d2g.revokeCount()).toBeGreaterThan(0)
  })

  test('Visitor fail-closed: auth failure, network outage, mid-read sign-in, ABA header, or leaked private fields revoke and clear data', async () => {
    const cases: Array<[string, AuthProbe[], ContextStep[]]> = [
      ['pre-check 503', [null, null, 'fail'], [{ body: guestContext }]],
      ['pre-check network throw', [null, null, 'throw'], [{ body: guestContext }]],
      ['context 503', [null, null, null], [{ body: guestContext }, { status: 503 }]],
      ['context network throw', [null, null, null], [{ body: guestContext }, { throwError: true }]],
      ['post-check 503', [null, null, null, 'fail'], [{ body: guestContext }, { body: guestContext }]],
      ['signed in during read', [null, null, null, { id: 'stu-1', role: 'STUDENT' }], [{ body: guestContext }, { body: guestContext }]],
      [
        'ABA authenticated header on GUEST',
        [null, null, null, null],
        [{ body: guestContext }, { body: guestContext, viewerHeader: JSON.stringify(['stu-1', 'STUDENT']) }],
      ],
      [
        'ABA student body on GUEST',
        [null, null, null, null],
        [{ body: guestContext }, { body: studentContext(), viewerHeader: JSON.stringify(['stu-1', 'STUDENT']) }],
      ],
      [
        'leaked programs on GUEST',
        [null, null, null, null],
        [{ body: guestContext }, { body: { ...guestContext, programs: studentContext().programs } }],
      ],
      [
        'leaked private name on GUEST',
        [null, null, null, null],
        [{ body: guestContext }, { body: { ...guestContext, name: 'اسم طالب خاص' } }],
      ],
    ]

    for (const [label, authQueue, contextQueue] of cases) {
      const qa = mountHook([...authQueue], [...contextQueue])
      qa.render()
      qa.run()
      await qa.reads[0]
      const before = qa.render()

      before.retryAfterService()
      qa.render()
      qa.run()
      await qa.reads[1]
      const after = qa.render()
      expect(after.checkingService, label).toBe(false)
      expect(after.dialogueGeneration, label).toBeGreaterThan(before.dialogueGeneration)
      expect(qa.revokeCount(), label).toBeGreaterThan(0)
      expect(after.data, label).toBeNull()
    }
  })

  test('verifyArrival never fires an authenticated callback for GUEST', async () => {
    const qa = mountHook([null, null, null, null], [{ body: guestContext }, { body: guestContext }])
    qa.render()
    qa.run()
    await qa.reads[0]
    let fired = 0
    qa.render().verifyArrival(() => {
      fired++
    })
    qa.render()
    qa.run()
    await qa.reads[1]
    expect(fired).toBe(0)
  })
})
