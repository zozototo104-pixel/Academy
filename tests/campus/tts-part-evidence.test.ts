import { expect, test } from 'bun:test'
import { speakCampusReply, type CampusReplySpeechResult } from '../../src/components/campus/campus-tts'

type Line = {
  text: string
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

function withSpeech(run: (h: {
  lines: Line[]
  results: CampusReplySpeechResult[]
  synth: { speaking: boolean; pending: boolean; cancels: number; onCancel?: () => void }
  events: string[]
  stop: () => void
  tick: (ms: number) => void
  pending: () => number
}) => void, answer = 'كلمة '.repeat(45)) {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const savedUtterance = Object.getOwnPropertyDescriptor(globalThis, 'SpeechSynthesisUtterance')
  const savedNow = Date.now
  let now = 1000, timerId = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const lines: Line[] = []
  const results: CampusReplySpeechResult[] = []
  const events: string[] = []
  const synth: { speaking: boolean; pending: boolean; cancels: number; onCancel?: () => void; getVoices: () => {lang:string;localService:boolean}[]; speak:(line:Line)=>void; cancel:()=>void } = {
    speaking: false, pending: false, cancels: 0,
    getVoices: () => [{ lang: 'ar-EG', localService: true }],
    speak: (line: Line) => { lines.push(line) },
    cancel: () => { synth.cancels++; events.push('cancel'); synth.onCancel?.() },
  }
  const tick = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > end) break
      now = next[1].at
      timers.delete(next[0])
      next[1].fn()
    }
    now = end
  }
  let stop: (() => void) | null = null
  try {
    Date.now = () => now
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      setTimeout(fn: () => void, ms: number) { const id = ++timerId; timers.set(id, { at: now + ms, fn }); return id },
      clearTimeout(id: number) { timers.delete(id) },
    } })
    Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', { configurable: true, value: class implements Line {
      onstart: (() => void) | null = null
      onend: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(public text: string) {}
    } })
    stop = speakCampusReply(synth as unknown as SpeechSynthesis, answer, 1, value => { events.push('done'); results.push(value) })
    if (!stop) throw new Error('Expected local voice')
    run({ lines, results, synth, events, stop, tick, pending: () => timers.size })
  } finally {
    synth.onCancel = undefined
    stop?.()
    Date.now = savedNow
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (savedUtterance) Object.defineProperty(globalThis, 'SpeechSynthesisUtterance', savedUtterance)
    else Reflect.deleteProperty(globalThis, 'SpeechSynthesisUtterance')
  }
}

test('accepted but unstarted first chunk is not silently treated as spoken', () => {
  withSpeech(({ lines, results, tick, pending }) => {
    expect(lines).toHaveLength(1)
    tick(1500)
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
    expect(lines).toHaveLength(1)
    expect(pending()).toBe(0)
  })
})

test('genuine first end cannot certify a silently unstarted second chunk', () => {
  withSpeech(({ lines, results, tick }) => {
    lines[0].onend?.()
    tick(50)
    expect(lines).toHaveLength(2)
    tick(1500)
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
  })
})

test('global speaking or pending cannot certify this utterance', () => {
  withSpeech(({ lines, results, synth, tick }) => {
    synth.speaking = true
    synth.pending = true
    tick(1400)
    expect(results).toEqual([])
    synth.speaking = false
    synth.pending = false
    tick(350)
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
    expect(lines).toHaveLength(1)
  })
})

test('explicit current start then stopped engine recovers known missing end exactly once', () => {
  withSpeech(({ lines, results, tick, pending, synth }) => {
    const staleStart = lines[0].onstart
    const staleEnd = lines[0].onend
    lines[0].onstart?.()
    tick(1450)
    expect(lines).toHaveLength(2)
    staleStart?.(); staleEnd?.()
    expect(results).toEqual([])
    lines[1].onend?.()
    tick(50)
    expect(results).toEqual([{ ok: true }])
    expect(synth.cancels).toBe(0)
    expect(pending()).toBe(0)
  })
})

test('late start from a cleared part cannot certify the next one', () => {
  withSpeech(({ lines, results, tick }) => {
    const staleStart = lines[0].onstart
    lines[0].onend?.()
    tick(50)
    expect(lines).toHaveLength(2)
    staleStart?.()
    tick(1500)
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
  })
})

test('every genuine end suffices even without start and cancellation ignores late events', () => {
  withSpeech(({ lines, results, tick, pending }) => {
    lines[0].onend?.(); tick(50)
    lines[1].onend?.(); tick(50)
    expect(results).toEqual([{ ok: true }])
    expect(pending()).toBe(0)
  })
  withSpeech(({ lines, results, tick, stop, pending, synth }) => {
    const lateStart = lines[0].onstart
    const lateEnd = lines[0].onend
    const lateError = lines[0].onerror
    stop(); lateStart?.(); lateEnd?.(); lateError?.(); tick(26000)
    expect(results).toEqual([])
    expect(pending()).toBe(0)
    expect(synth.cancels).toBe(1)
  })
})

test('a current part that remains busy retains the existing 25s timeout', () => {
  withSpeech(({ results, synth, tick, pending }) => {
    synth.speaking = true
    tick(24900)
    expect(results).toEqual([])
    tick(500)
    expect(results).toEqual([{ ok: false, reason: 'timeout' }])
    expect(synth.cancels).toBe(1)
    expect(pending()).toBe(0)
  })
})


test('idle unstarted failure clears handlers and cancels before done, once', () => {
  withSpeech(({ lines, results, synth, tick, pending, events, stop }) => {
    const lateStart = lines[0].onstart
    const lateEnd = lines[0].onend
    const lateError = lines[0].onerror
    let clearedAtCancel: unknown
    synth.onCancel = () => {
      clearedAtCancel = [lines[0].onstart, lines[0].onend, lines[0].onerror, pending()]
      // A browser may synchronously deliver callbacks while cancelling.
      lateStart?.(); lateEnd?.(); lateError?.()
    }
    tick(1500)
    expect(events).toEqual(['cancel', 'done'])
    expect(clearedAtCancel).toEqual([null, null, null, 0])
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
    expect(synth.cancels).toBe(1)
    lateStart?.(); lateEnd?.(); lateError?.(); stop(); tick(26000)
    expect(lines).toHaveLength(1)
    expect(synth.cancels).toBe(1)
    expect(results).toHaveLength(1)
    expect(pending()).toBe(0)
  })
})

test('a throwing cancellation still produces exactly one honest failure', () => {
  withSpeech(({ lines, results, synth, tick, pending, events, stop }) => {
    const lateEnd = lines[0].onend
    synth.onCancel = () => { lateEnd?.(); throw new Error('cancel rejected') }
    tick(1500)
    expect(events).toEqual(['cancel', 'done'])
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
    expect(synth.cancels).toBe(1)
    tick(26000)
    expect(lines).toHaveLength(1)
    expect(results).toHaveLength(1)
    expect(pending()).toBe(0)
    synth.onCancel = undefined
    stop()
    expect(synth.cancels).toBe(1)
  })
})


test('explicit stop after an ordinary synthesis error keeps its existing cancellation', () => {
  withSpeech(({ lines, results, synth, stop }) => {
    lines[0].onerror?.()
    expect(results).toEqual([{ ok: false, reason: 'synthesis' }])
    expect(synth.cancels).toBe(0)
    stop()
    expect(synth.cancels).toBe(1)
  })
})
