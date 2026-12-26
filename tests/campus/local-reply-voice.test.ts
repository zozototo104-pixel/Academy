import { expect, test } from 'bun:test'
import {
  campusEmployeeReplyErrorMessage,
  campusLocalArabicVoice,
  campusMicErrorMessage,
  campusVoiceAccessErrorMessage,
  speakCampusReply,
  waitForCampusLocalArabicVoice,
} from '../../src/components/campus/campus-tts'

function voice(lang: string, localService: boolean) {
  return { lang, localService } as SpeechSynthesisVoice
}

test('a remote Arabic voice or a local non-Arabic voice cannot read a campus reply', () => {
  const synth = {
    getVoices: () => [voice('ar-SA', false), voice('en-US', true)],
    speak: () => { throw new Error('Private reply must not be spoken') },
  } as unknown as SpeechSynthesis
  let resumed = false
  expect(speakCampusReply(synth, 'رد حساب تجريبي', 1, () => { resumed = true })).toBeNull()
  expect(resumed).toBe(false)
})

test('uses only a browser-reported local Arabic voice', () => {
  const local = voice('ar-EG', true)
  const synth = { getVoices: () => [voice('ar-SA', false), local] } as unknown as SpeechSynthesis
  expect(campusLocalArabicVoice(synth)).toBe(local)
})

test('a missing voice inventory fails closed', () => {
  const synth = { getVoices: () => { throw new Error('Unavailable') } } as unknown as SpeechSynthesis
  expect(campusLocalArabicVoice(synth)).toBeUndefined()
})

test('voice messages distinguish permission, network, microphone, and employee reply failures', () => {
  expect(campusVoiceAccessErrorMessage({ active: false })).toContain('صلاحية الصوت')
  expect(campusVoiceAccessErrorMessage({ status: 401 })).toContain('صلاحية الصوت')
  expect(campusVoiceAccessErrorMessage({ status: 503 })).toContain('الشبكة أو خدمة التحقق')
  expect(campusVoiceAccessErrorMessage({ network: true })).toContain('الشبكة أو خدمة التحقق')
  expect(campusMicErrorMessage('not-allowed')).toContain('اسمح بالميكروفون')
  expect(campusMicErrorMessage('audio-capture')).toContain('الميكروفون غير متاح')
  expect(campusMicErrorMessage('network')).toContain('شبكة التعرف على الصوت')
  expect(campusEmployeeReplyErrorMessage()).toContain('جواب الموظف')
})

test('waits for voiceschanged and still rejects a remote Arabic voice', async () => {
  const listeners = new Set<() => void>()
  let voices: SpeechSynthesisVoice[] = []
  const synth = {
    getVoices: () => voices,
    addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
  } as unknown as SpeechSynthesis
  const waiting = waitForCampusLocalArabicVoice(synth, { timeoutMs: 100 })
  voices = [voice('ar-SA', false)]
  listeners.forEach((listener) => listener())
  const local = voice('ar-EG', true)
  voices = [voice('ar-SA', false), local]
  listeners.forEach((listener) => listener())
  expect(await waiting).toBe(local)
  expect(listeners.size).toBe(0)
})

test('voice inventory wait times out closed and cleans its listener', async () => {
  const listeners = new Set<() => void>()
  const synth = {
    getVoices: () => [voice('ar-SA', false)],
    addEventListener: (_name: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => listeners.delete(listener),
  } as unknown as SpeechSynthesis
  expect(await waitForCampusLocalArabicVoice(synth, { timeoutMs: 5 })).toBeUndefined()
  expect(listeners.size).toBe(0)
})

test('speech synthesis failure is reported instead of finishing silently', () => {
  const local = voice('ar-EG', true)
  const utterances: any[] = []
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).SpeechSynthesisUtterance = class {
    voice: unknown
    lang = ''
    pitch = 1
    onend: (() => void) | null = null
    onerror: ((event: { error: string }) => void) | null = null
    constructor(public text: string) { utterances.push(this) }
  }
  const synth = {
    getVoices: () => [local],
    speaking: true,
    pending: false,
    speak: () => {},
    cancel: () => {},
  } as unknown as SpeechSynthesis
  let result: unknown
  const cancel = speakCampusReply(synth, 'رد مكتوب', 1, (value) => { result = value })
  expect(cancel).not.toBeNull()
  utterances[0].onerror({ error: 'synthesis-failed' })
  expect(result).toEqual({ ok: false, reason: 'synthesis' })
})

test('speech synthesis throw is reported as a reading failure', () => {
  const local = voice('ar-EG', true)
  ;(globalThis as any).window = globalThis
  ;(globalThis as any).SpeechSynthesisUtterance = class {
    voice: unknown
    lang = ''
    pitch = 1
    onend: (() => void) | null = null
    onerror: ((event: { error: string }) => void) | null = null
    constructor(public text: string) {}
  }
  const synth = {
    getVoices: () => [local],
    speaking: false,
    pending: false,
    speak: () => { throw new Error('blocked') },
    cancel: () => {},
  } as unknown as SpeechSynthesis
  let result: unknown
  speakCampusReply(synth, 'رد مكتوب', 1, (value) => { result = value })
  expect(result).toEqual({ ok: false, reason: 'synthesis' })
})

test('CampusCall wires local failures and voiceschanged independently of verified Gemini eligibility', async () => {
  const source = await Bun.file('src/components/campus/CampusCall.tsx').text()
  expect(source).toContain('campusVoiceAccessErrorMessage({ network: true })')
  expect(source).toContain('campusVoiceAccessErrorMessage({ status: response.status })')
  expect(source).toContain('campusVoiceAccessErrorMessage({ active: false })')
  expect(source).toContain('campusMicErrorMessage(event.error)')
  expect(source).toContain('campusEmployeeReplyErrorMessage()')
  expect(source).toContain('تعذّرت قراءة رد الموظف صوتيًا')
  expect(source).toContain('waitForCampusLocalArabicVoice(synth')
  expect(source).toContain('campusGeminiLiveEnabled(deskLiveEnabled)')
  expect(source).toContain("if (!allowLive || disabled || stopRef.current || !consent) return")
  expect(source).not.toContain('تعذّر التحقق من صلاحية الصوت. حدّث الاشتراك.')
})

// Older engines may offer only the onvoiceschanged property, not EventTarget.
test('fallback voiceschanged handler is restored on timeout and abort', async () => {
  const prior = () => {}
  const synth = { getVoices: () => [], onvoiceschanged: prior } as unknown as SpeechSynthesis
  const timed = waitForCampusLocalArabicVoice(synth, { timeoutMs: 3 })
  expect(synth.onvoiceschanged).not.toBe(prior)
  expect(await timed).toBeUndefined()
  expect(synth.onvoiceschanged).toBe(prior)
  const controller = new AbortController()
  const stopped = waitForCampusLocalArabicVoice(synth, { timeoutMs: 100, signal: controller.signal })
  controller.abort()
  expect(await stopped).toBeUndefined()
  expect(synth.onvoiceschanged).toBe(prior)
})
