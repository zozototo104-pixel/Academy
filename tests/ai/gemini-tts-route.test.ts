import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { DEFAULT_GEMINI_TTS_MODEL, pcmToWav } from '../../src/lib/gemini-tts-audio'

mock.module('@/lib/db', () => ({
  db: { setting: { findUnique: async ({ where }: { where: { key: string } }) =>
    where.key === 'GEMINI_API_KEY' ? { value: 'qa-fixture-not-a-real-key' } : null } },
}))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ role: 'STUDENT', id: 'qa-tts-student' }) }))

const fetchBefore = globalThis.fetch
const modelOverrideBefore = process.env.GEMINI_TTS_MODEL
const fixtures = pcmToWav(Buffer.from([0x01, 0x00, 0x02, 0x00]))
const text = 'هذا اختبار للصوت في الأكاديمية.'
const requests: { url: string; body: { contents: { parts: { text: string }[] }[] } }[] = []
let googleStatus = 200
beforeAll(() => {
  delete process.env.GEMINI_TTS_MODEL
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (new URL(url).origin !== 'https://generativelanguage.googleapis.com') throw new Error('Unexpected network request')
    requests.push({ url, body: JSON.parse(String(init?.body)) })
    return googleStatus === 401
      ? Response.json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'API key not valid.' } }, { status: 401 })
      : Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: fixtures.toString('base64'), mimeType: 'audio/wav' } }] } }] })
  }, { preconnect: fetchBefore.preconnect }) as typeof fetch
})
afterAll(() => {
  globalThis.fetch = fetchBefore
  if (modelOverrideBefore === undefined) delete process.env.GEMINI_TTS_MODEL
  else process.env.GEMINI_TTS_MODEL = modelOverrideBefore
})

function request() {
  return new NextRequest('http://localhost/api/ai/tts', { method: 'POST', body: JSON.stringify({ text }) })
}

test('student TTS route uses Gemini v1beta and sends playable provider WAV without rewriting it', async () => {
  const { normalizeGeminiModelName } = await import('../../src/lib/gemini')
  expect(normalizeGeminiModelName('gemini-3.8-flash-tts')).toBe('gemini-3.8-flash-tts')
  const { POST } = await import('../../src/app/api/ai/tts/route')
  const response = await POST(request())
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('audio/wav')
  expect(Buffer.from(await response.arrayBuffer()).toString('base64')).toBe(fixtures.toString('base64'))
  expect(new URL(requests[0].url).pathname).toBe(`/v1beta/models/${DEFAULT_GEMINI_TTS_MODEL}:generateContent`)
  expect(requests[0].body.contents[0].parts[0].text).toBe(text)
})

test('a rejected key remains a credential failure, not a playable response', async () => {
  googleStatus = 401
  const { POST } = await import('../../src/app/api/ai/tts/route')
  const response = await POST(request())
  expect(response.status).toBe(401)
  expect((await response.json()).error).toContain('مفتاح Gemini')
})
