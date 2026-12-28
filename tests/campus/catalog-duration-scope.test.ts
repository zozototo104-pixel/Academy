import { afterAll, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const title = 'إدارة سلاسل الإمداد'
const published = 'كم مدة الدراسة المعلنة بالأشهر لبرنامج ' + title + '؟'
const cases = {
  hidden: published,
  withdraw: published,
  genericHours: 'كم ساعة تدريبية في البرامج المطروحة؟',
  generalContext: 'قبل التسجيل، شو مدة الدراسة بالبرامج المتاحة؟',
  ambiguous: 'برنامج ' + title + '، قديش بالضبط؟',
  genericCurrent: 'بالنسبة للبرامج المتاحة اليوم، كم بالضبط؟',
  personal: 'كم شهر بقي لي حتى ينتهي تسجيلي الشخصي في برنامج ' + title + '؟',
  personalDays: 'في برنامج ' + title + '، كم يوم متبقي على انتهاء اشتراكي أنا؟',
  personalExpiry: 'شو مدة صلاحية تسجيلي ببرنامج ' + title + '؟',
}
const originalFetch = globalThis.fetch
afterAll(() => { globalThis.fetch = originalFetch; mock.restore() })
let scenario = '', composed = false
const reads: (string | undefined)[] = [], blocked: string[] = []
const stop = (name: string) => () => { blocked.push(name); throw Error(name) }
globalThis.fetch = Object.assign(stop('network'), { preconnect: stop('preconnect') })

// Real public reader over a projected in-memory offering. Count duration reads separately from title discovery.
const program = { findMany: async ({ where, select }) => {
  if (!where.active || where.registrationStatus !== 'OPEN' || select.price) return stop('unexpected projection')()
  if (select.hours) reads.push(where.id)
  const hidden = scenario === 'hidden' || (scenario === 'withdraw' && composed)
  const row = { id: 'publicA', slug: 'publicA', titleAr: title, category: 'DIPLOMA', active: true,
    registrationStatus: 'OPEN', hours: 317, admissionRules: { academicProfile: {
      durationLabel: '11 شهرًا', hiddenSections: hidden ? ['duration'] : [],
    } } }
  return [Object.fromEntries(Object.entries(row).filter(([key]) => select[key]))]
} }
mock.module('@/lib/db', () => ({ db: new Proxy({ program }, { get: (_, key) => key === 'program' ? program : stop(String(key))() }) }))
mock.module('@/lib/campus-account-status', () => ({ readCampusAccountContext: stop('private account') }))
mock.module('@/lib/campus-context', () => ({ readCampusContext: stop('full context') }))
mock.module('next/server', () => ({ NextResponse: Response, NextRequest, after: stop('after') }))
const actor = async () => scenario.startsWith('personal') ? {
  id: 'fixture', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date(), email: 'student@example.invalid',
} : null
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: actor, getCurrentUser: actor }))
mock.module('@/lib/campus-hub', () => ({ countCampus: async () => null, deskProfile: async () => ({ ai: true }) }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))

// Always propose duration, including when the user asks about their own expiry.
mock.module('@/lib/text-ai', () => ({ textAiCompleteJson: stop('unexpected model'), textAiComplete: async opts => {
  const checked = value => { const raw = JSON.stringify(value); opts.validate?.(raw); return raw }
  const text = opts.history[0].text
  if (opts.system.includes('عقل فهم واحد')) return checked({ mode: 'tools', decisions: [{
    index: 1, text: JSON.parse(text).question, polarity: 'positive', owner: 'public', service: 'programs.catalog',
    scope: 'public', parameters: { aspect: 'duration', ...scenario.startsWith('gen') ? {} : { searchTitles: [title] } },
  }] })
  composed = true
  const frame = text.match(/\[\[C([A-Za-z0-9]+):1\]\]([\s\S]*?)\[\[\/C\1:1\]\]/)
  if (!frame) return stop('unexpected stage')()
  return checked({ nonce: frame[1], parts: [{ index: 1, text: 'من الدليل: ' + frame[2].match(/\{\{F\d+\}\}/g).join(' ') }] })
} }))
const { POST } = await import('@/app/api/campus/talk/route')

for (const [name, question] of Object.entries(cases)) test('catalog duration: ' + name, async () => {
  scenario = name
  reads.length = blocked.length = 0
  composed = false
  const response = await POST(new NextRequest('http://localhost/api/campus/talk', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ desk: 'admissions-officer', question, programId: name === 'personal' ? 'publicA' : undefined }),
  }))
  const reply = await response.json()
  expect(response.status).toBe(200)
  expect(blocked).toEqual([])
  if (name === 'hidden' || name === 'genericHours' || name === 'generalContext') {
    expect(reply.outcome).toBe('answer')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.every(id => id === (name === 'hidden' ? 'publicA' : undefined))).toBe(true)
    expect(reply.answer).toContain('317 ساعة')
    expect(reply.answer).toContain('ليست مدة تقويمية')
    expect(reply.answer).not.toMatch(/317 (شهر|يوم|أسبوع)/)
    if (name === 'hidden') {
      expect(reply.answer).toContain('مدة الدراسة المعلنة غير مذكورة')
      expect(reply.answer).not.toContain('11')
    } else expect(reply.answer).toContain('11 شهرًا')
    return
  }
  if (name === 'withdraw') {
    expect(composed).toBe(true)
    expect(reads.length).toBeGreaterThan(1)
  } else expect(reads).toHaveLength(0)
  expect(['clarify', 'unavailable']).toContain(reply.outcome)
  expect(reply.answer).not.toMatch(/[0-9٠-٩]/)
  expect(reply.actions).toEqual([])
  expect(reply.parts?.flatMap(part => part.actions ?? []) ?? []).toEqual([])
})
