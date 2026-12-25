import { expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

const context: CampusContext = {
  role: 'STUDENT',
  name: 'QA STUDENT',
  programs: [
    { id: 'p-a', title: 'إدارة المشاريع والقيادة', supervisor: null },
    { id: 'p-b', title: 'التدريب والقيادة', supervisor: null },
  ],
  cards: [],
}

const binding: CampusReadBinding = {
  actorId: 'student-1',
  role: 'STUDENT',
  enrolled: [
    { programId: 'p-a', enrollmentId: 'enr-a' },
    { programId: 'p-b', enrollmentId: 'enr-b' },
  ],
  admissions: [
    { programId: 'p-a', admissionId: 'adm-a' },
    { programId: 'p-b', admissionId: 'adm-b' },
  ],
  publicProgramIds: [],
}

const chooseReview = async (
  role: string,
  question: string,
  scope: 'account' | 'programme',
  parameters: Record<string, unknown>,
  previous?: string,
) => {
  const response = {
    mode: 'tools',
    decisions: [
      {
        index: 1,
        text: question,
        polarity: 'positive',
        owner: 'self',
        service: 'reviews.status',
        scope,
        parameters,
      },
    ],
  }
  return selectCampusSharedUnderstanding(
    [{ index: 1, operationText: question, desk: 'academic-affairs' }],
    role,
    async opts => {
      opts.validate?.(JSON.stringify(response))
      return JSON.stringify(response)
    },
    undefined,
    undefined,
    { question, previous, selectedProgrammePresent: true },
  )
}

test('all 5 review families wire cleanly with status/list/count, semester, state and programmeRef', async () => {
  const cases: {
    question: string
    scope: 'account' | 'programme'
    parameters: Record<string, unknown>
    expectedTarget: Record<string, unknown>
    expectedProgramId?: string
  }[] = [
    {
      question: 'شو حالة التماس إعادة الفتح بالفصل الأول في برنامج إدارة المشاريع والقيادة؟',
      scope: 'programme',
      parameters: { family: 'reopen', purpose: 'status', target: 'unique', semester: 1, programmeRef: 'named' },
      expectedTarget: { family: 'reopen', semester: 1 },
      expectedProgramId: 'p-a',
    },
    {
      question: 'هل تمديد المدة الكاملة مقبول في برنامج التدريب والقيادة؟',
      scope: 'programme',
      parameters: { family: 'extension', purpose: 'status', target: 'unique', semester: null, programmeRef: 'named' },
      expectedTarget: { family: 'extension', semester: null },
      expectedProgramId: 'p-b',
    },
    {
      question: 'اعرض اعتراضات علامات الوحدات المعلقة',
      scope: 'account',
      parameters: { family: 'unit-grade', purpose: 'list', target: 'family', semester: 'any', state: 'PENDING' },
      expectedTarget: { family: 'unit-grade', collection: true, state: 'PENDING' },
    },
    {
      question: 'كم مراجعة امتحان شامل تمت مراجعتها في برنامج التدريب والقيادة؟',
      scope: 'programme',
      parameters: { family: 'final-grade', purpose: 'count', target: 'family', semester: 3, state: 'REVIEWED', programmeRef: 'named' },
      expectedTarget: { family: 'final-grade', semester: 3, count: true, collection: true, state: 'REVIEWED' },
      expectedProgramId: 'p-b',
    },
    {
      question: 'شو قائمة إثباتات الدفع المقبولة؟',
      scope: 'account',
      parameters: { family: 'proof', purpose: 'list', target: 'family', semester: 'any', state: 'ACCEPTED' },
      expectedTarget: { family: 'proof', collection: true, state: 'ACCEPTED' },
    },
  ]

  for (const c of cases) {
    const understanding = await chooseReview('STUDENT', c.question, c.scope, c.parameters)
    expect(understanding.selections.get(1)).toBe('reviews.status')
    const plan = planCampusDialogueTools(
      { desk: 'exams-appeals', question: c.question, programId: 'p-a' },
      context,
      binding,
      Date.now() + 10000,
      undefined,
      understanding,
    )
    if (!plan || plan.overflow) throw new Error('expected ordered plan for ' + c.question)
    const op = plan.clauses[0].operations[0]
    const invoke = plan.invocations.get(JSON.stringify(op))
    expect(invoke?.reviewTarget).toEqual(c.expectedTarget as import('@/lib/campus-review-target').CampusStudentReviewTarget)
    expect(plan.registry.verified(op.scope)?.programId).toBe(c.expectedProgramId)
    plan.registry.dispose()
  }
})

test('reviews.status rejects non-STUDENT roles, forged IDs, illegal semesters, and state on status queries', async () => {
  for (const role of ['GUEST', 'VISITOR', 'UNVERIFIED', 'DISABLED', 'SUPERVISOR', 'ADMIN']) {
    const res = await chooseReview(role, 'شو حالة اعتراضي؟', 'account', {
      family: 'reopen',
      purpose: 'status',
      target: 'unique',
      semester: 1,
    })
    expect(res.selections.size).toBe(0)
  }

  const invalidParams: [string, 'account' | 'programme', Record<string, unknown>][] = [
    ['forged id', 'account', { family: 'reopen', purpose: 'status', target: 'unique', semester: 1, reviewId: 'abc' }],
    ['state on status', 'account', { family: 'reopen', purpose: 'status', target: 'unique', semester: 1, state: 'PENDING' }],
    ['semester 3 on reopen', 'account', { family: 'reopen', purpose: 'list', target: 'family', semester: 3 }],
    ['null semester on account extension', 'account', { family: 'extension', purpose: 'status', target: 'unique', semester: null }],
    ['wrong target for count', 'account', { family: 'proof', purpose: 'count', target: 'unique', semester: 'any' }],
    ['semester 1 on proof', 'account', { family: 'proof', purpose: 'status', target: 'unique', semester: 1 }],
    ['mutation field', 'programme', { family: 'extension', purpose: 'status', target: 'unique', semester: 1, programmeRef: 'selected', action: 'approve' }],
    ['programmeId injected', 'programme', { family: 'extension', purpose: 'status', target: 'unique', semester: 1, programmeRef: 'selected', programId: 'p-b' }],
  ]
  for (const [label, scope, params] of invalidParams) {
    const res = await chooseReview('STUDENT', 'شو حالة اعتراضي؟', scope, params)
    expect(res.selections.size, label).toBe(0)
  }
})

test('talk route enforces typed reviewTarget and re-verifies snapshot post-phrasing', () => {
  const child = Bun.spawnSync(
    [
      process.execPath,
      '-e',
      String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let user = { id: 'student-1', role: 'STUDENT', status: 'ACTIVE', email: 's@example.test', emailVerifiedAt: new Date() }
let readCalls = 0
let reviewState = 'PENDING'
let mutateDuringPhrasing = false
let seenTargets = []
let seenScopes = []

const context = {
  role: 'STUDENT',
  name: 'QA',
  cards: [],
  programs: [
    { id: 'p-a', title: 'إدارة المشاريع والقيادة', state: 'active', study: true, supervisor: null },
    { id: 'p-b', title: 'التدريب والقيادة', state: 'active', study: true, supervisor: null },
  ],
}
const binding = {
  actorId: 'student-1',
  role: 'STUDENT',
  publicProgramIds: [],
  enrolled: [
    { programId: 'p-a', enrollmentId: 'enr-a' },
    { programId: 'p-b', enrollmentId: 'enr-b' },
  ],
  admissions: [
    { programId: 'p-a', admissionId: 'adm-a' },
    { programId: 'p-b', admissionId: 'adm-b' },
  ],
}

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({
  deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }),
  countCampus: async () => null,
}))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => user, getCurrentUser: async () => user }))
mock.module('@/lib/campus-minimal-binding', () => ({
  readCampusMinimalBinding: async () => ({ context, binding, minimalBinding: true }),
}))
mock.module('@/lib/campus-review-facts', () => ({
  readCampusStudentReviewTarget: async (target, scope) => {
    readCalls++
    seenTargets.push(target)
    seenScopes.push({ kind: scope.kind, programId: scope.programId, enrollmentIds: scope.enrollmentIds })
    return { status: 'ok', facts: ['التماس مراجعة الدرجة الشاملة: ' + reviewState] }
  },
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [{
          index: 1,
          text: 'شو صار بوضعي بالفصل الشامل في برنامج التدريب والقيادة؟',
          polarity: 'positive',
          owner: 'self',
          service: 'reviews.status',
          scope: 'programme',
          parameters: { family: 'final-grade', purpose: 'status', target: 'unique', semester: 3, programmeRef: 'named' },
          confidence: 0.95,
        }],
      })
    }
    if (mutateDuringPhrasing) reviewState = 'REVIEWED'
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    if (frames.length) {
      return JSON.stringify({
        nonce: frames[0][2],
        parts: frames.map(f => ({
          index: Number(f[3]),
          text: 'حالة مراجعتك في السجل: ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' '),
        })),
      })
    }
    const token = opts.history[0].text.match(/\{\{F\d+\}\}/)?.[0] ?? '{{F1}}'
    return 'حالة مراجعتك في السجل: ' + token
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')

const makeReq = () =>
  new Request('http://localhost/api/campus/talk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      desk: 'exams-appeals',
      programId: 'p-a',
      question: 'شو صار بوضعي بالفصل الشامل في برنامج التدريب والقيادة؟',
    }),
  })

const res1 = await POST(makeReq())
const body1 = await res1.json()
assert.equal(body1.outcome, 'answer', JSON.stringify(body1))
assert.equal(body1.source, 'ai', JSON.stringify(body1))
assert.ok(body1.answer.includes('PENDING'))
assert.deepEqual(seenTargets[0], { family: 'final-grade', semester: 3 })
assert.deepEqual(seenScopes[0], { kind: 'programme', programId: 'p-b', enrollmentIds: ['enr-b'] })
assert.ok(readCalls >= 2, 'post-phrasing source guard must re-read the exact bound reviewTarget')

readCalls = 0
mutateDuringPhrasing = true
const res2 = await POST(makeReq())
const body2 = await res2.json()
assert.equal(body2.outcome, 'unavailable', JSON.stringify(body2))
assert.ok(!body2.answer.includes('PENDING'), 'stale review snapshot must never be delivered after mutation')
assert.ok(readCalls >= 2)
console.log('REVIEW_WIRE_OK')
`,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  )
  const out = child.stdout.toString() + child.stderr.toString()
  expect(child.exitCode, out).toBe(0)
  expect(out).toContain('REVIEW_WIRE_OK')
})
