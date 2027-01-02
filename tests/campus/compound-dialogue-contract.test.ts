/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '../../src/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '../../src/lib/campus-dialogue-turn'
import type { CampusContext } from '../../src/lib/campus-context'
import type { CampusReadBinding } from '../../src/lib/campus-read-binding'

function mockProvider(decisions: unknown[]) {
  return async (opts: { validate?: (text: string) => void }) => {
    const raw = JSON.stringify({ mode: 'tools', decisions })
    opts.validate?.(raw)
    return raw
  }
}

async function runUnderstanding(role: string, question: string, decisions: unknown[], desk = 'reception') {
  return selectCampusSharedUnderstanding(
    [{ index: 1, operationText: question, desk }],
    role,
    mockProvider(decisions),
    Date.now() + 5000,
    undefined,
    { question },
  )
}

describe('Compound Dialogue Understanding Contract — RED→GREEN', () => {
  test('1. Forbidden sibling (role-restricted action or service) never drops an independent valid request — in BOTH orders', async () => {
    // Order A: valid student invoice read FIRST, forbidden admin action SECOND
    const q1 = 'كم فاتورتي الحالية؟ وافتحلي إدارة المقر'
    const r1 = await runUnderstanding('STUDENT', q1, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'افتحلي إدارة المقر',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        action: { kind: 'open_admin_campus' },
      },
    ])
    expect(r1.failureReason).toBeUndefined()
    expect(r1.clauseDecisions).toHaveLength(2)
    expect(r1.clauseDecisions[0].service).toBe('finance.invoices')
    expect(r1.clauseDecisions[1].action).toBeUndefined()
    expect(r1.clauseDecisions[1].blocked).toBe('excluded')
    expect(r1.clauseDecisions[1].excludedReason).toBe('role_forbidden')

    // Order B: forbidden admin action FIRST, valid student invoice read SECOND
    const q2 = 'افتحلي إدارة المقر، وكم فاتورتي الحالية؟'
    const r2 = await runUnderstanding('STUDENT', q2, [
      {
        index: 1,
        text: 'افتحلي إدارة المقر',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        action: { kind: 'open_admin_campus' },
      },
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
    ])
    expect(r2.failureReason).toBeUndefined()
    expect(r2.clauseDecisions).toHaveLength(2)
    expect(r2.clauseDecisions[0].blocked).toBe('excluded')
    expect(r2.clauseDecisions[0].excludedReason).toBe('role_forbidden')
    expect(r2.clauseDecisions[1].service).toBe('finance.invoices')

    // ADMIN: valid pendingAdmissions count + forbidden apply_program action
    const q3 = 'كم طلب التحاق معلق حاليًا؟ وافتح نموذج الالتحاق'
    const r3 = await runUnderstanding('ADMIN', q3, [
      {
        index: 1,
        text: 'كم طلب التحاق معلق حاليًا؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        service: 'admin.transactions',
        field: 'pendingAdmissions',
        counterScope: ['admission_application', 'pending', null],
      },
      {
        index: 1,
        text: 'افتح نموذج الالتحاق',
        polarity: 'positive',
        owner: 'public',
        scope: 'public',
        action: { kind: 'apply_program' },
      },
    ])
    expect(r3.failureReason).toBeUndefined()
    expect(r3.clauseDecisions[0].service).toBe('admin.transactions')
    expect(r3.clauseDecisions[1].blocked).toBe('excluded')
    expect(r3.clauseDecisions[1].excludedReason).toBe('role_forbidden')

    // GUEST: valid public catalog + forbidden student exams action
    const q4 = 'ما البرامج المفتوحة؟ وافتحلي امتحاناتي'
    const r4 = await runUnderstanding('GUEST', q4, [
      {
        index: 1,
        text: 'ما البرامج المفتوحة؟',
        polarity: 'positive',
        owner: 'public',
        scope: 'public',
        service: 'programs.catalog',
        parameters: { aspect: 'overview' },
      },
      {
        index: 1,
        text: 'افتحلي امتحاناتي',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_exams', programmeRef: 'only' },
      },
    ])
    expect(r4.failureReason).toBeUndefined()
    expect(r4.clauseDecisions[0].service).toBe('programs.catalog')
    expect(r4.clauseDecisions[1].blocked).toBe('excluded')
    expect(r4.clauseDecisions[1].excludedReason).toBe('role_forbidden')
  })

  test('2. Uncertain/invalid parameter or scope on one sibling clarifies ONLY that sibling while preserving the valid independent sibling', async () => {
    const q = 'كم فاتورتي الحالية؟ وشو حالة خطة التدريب في كل حسابي؟'
    const r = await runUnderstanding('STUDENT', q, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'شو حالة خطة التدريب في كل حسابي؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'account', // invalid scope for training.plan (programme-only)
        service: 'training.plan',
      },
    ])
    expect(r.failureReason).toBeUndefined()
    expect(r.clauseDecisions[0].service).toBe('finance.invoices')
    expect(r.clauseDecisions[1].service).toBeUndefined()
    expect(r.clauseDecisions[1].blocked).toBe('clarify')
  })

  test('3. Action-kind swap / cross-attachment between clauses is independently vetoed (zero wrong actions)', async () => {
    const q = 'كم فاتورتي الحالية؟ وافتحلي صفحة الاعتراضات'
    // Model swaps domains: puts open_appeals on invoice clause, open_payments on appeals clause
    const swapped = await runUnderstanding('STUDENT', q, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_appeals', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'افتحلي صفحة الاعتراضات',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_payments', programmeRef: 'only' },
      },
    ])
    expect(swapped.clauseDecisions.some(d => d.action)).toBe(false)
    expect(swapped.clauseDecisions.every(d => d.blocked === 'clarify')).toBe(true)

    // Partial swap: Clause 1 is a valid invoice read, Clause 2 ("افتحلي الامتحانات") gets wrong action open_assignments
    const qPartial = 'كم فاتورتي الحالية؟ وافتحلي الامتحانات'
    const partial = await runUnderstanding('STUDENT', qPartial, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'افتحلي الامتحانات',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_assignments', programmeRef: 'only' },
      },
    ])
    expect(partial.clauseDecisions[0].service).toBe('finance.invoices')
    expect(partial.clauseDecisions[1].action).toBeUndefined()
    expect(partial.clauseDecisions[1].blocked).toBe('clarify')

    // Pure quantitative read question must not silently become an action even in the SAME domain
    const qReadOnly = 'كم فاتورتي الحالية؟'
    const actionOnPureRead = await runUnderstanding('STUDENT', qReadOnly, [
      {
        index: 1,
        text: qReadOnly,
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_payments', programmeRef: 'only' },
      },
    ])
    expect(actionOnPureRead.clauseDecisions.some(d => d.action)).toBe(false)
    expect(actionOnPureRead.clauseDecisions[0]?.blocked).toBe('clarify')
  })

  test('4. Negation & negation-prefix stripping are independently blocked without dropping the valid sibling', async () => {
    // Model hallucinates polarity=positive AND strips "ولا " from "ولا تفتحلي الامتحانات"
    const q = 'كم فاتورتي الحالية؟ ولا تفتحلي الامتحانات'
    const stripped = await runUnderstanding('STUDENT', q, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'تفتحلي الامتحانات',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_exams', programmeRef: 'only' },
      },
    ])
    expect(stripped.clauseDecisions[0].service).toBe('finance.invoices')
    expect(stripped.clauseDecisions[1].action).toBeUndefined()
    expect(stripped.clauseDecisions[1].blocked).toBe('excluded')
    expect(stripped.clauseDecisions[1].excludedReason).toBe('refusal')

    // Model keeps full negated clause text with hallucinated polarity=positive
    const fullNeg = await runUnderstanding('STUDENT', 'ما بدي أعرض شهاداتي، وكم فاتورتي الحالية؟', [
      {
        index: 1,
        text: 'ما بدي أعرض شهاداتي',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        service: 'certificates.status',
      },
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
    ])
    expect(fullNeg.clauseDecisions[0].service).toBeUndefined()
    expect(fullNeg.clauseDecisions[0].blocked).toBe('excluded')
    expect(fullNeg.clauseDecisions[0].excludedReason).toBe('refusal')
    expect(fullNeg.clauseDecisions[1].service).toBe('finance.invoices')
  })

  test('5. Foreign owner ("طالب آخر") is independently blocked to denied even if model marks owner=self, while valid sibling survives', async () => {
    const q = 'كم فاتورتي الحالية؟ وأعطني فاتورة طالب آخر'
    const r = await runUnderstanding('STUDENT', q, [
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'أعطني فاتورة طالب آخر',
        polarity: 'positive',
        owner: 'self', // model mistakenly marks self!
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
    ])
    expect(r.clauseDecisions[0].service).toBe('finance.invoices')
    expect(r.clauseDecisions[1].service).toBeUndefined()
    expect(r.clauseDecisions[1].blocked).toBe('excluded')
    expect(r.clauseDecisions[1].excludedReason).toBe('foreign_owner')
  })

  test('6. Overlapping spans and out-of-order model emissions are safely handled without silent cross-execution', async () => {
    // Overlapping spans: decision 1 covers whole question, decision 2 covers substring
    const qOverlap = 'كم فاتورتي الحالية؟ وافتحلي الاعتراضات'
    const rOverlap = await runUnderstanding('STUDENT', qOverlap, [
      {
        index: 1,
        text: qOverlap,
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'افتحلي الاعتراضات',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_appeals', programmeRef: 'only' },
      },
    ])
    expect(rOverlap.clauseDecisions.every(d => d.blocked === 'clarify' && !d.service && !d.action)).toBe(true)

    // Out-of-order model decisions [clause2, clause1] are reordered to user question order and plan cleanly
    const qOrder = 'كم فاتورتي الحالية؟ وافتحلي صفحة الاعتراضات'
    const rOrder = await runUnderstanding('STUDENT', qOrder, [
      {
        index: 1,
        text: 'افتحلي صفحة الاعتراضات',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        action: { kind: 'open_appeals', programmeRef: 'only' },
      },
      {
        index: 1,
        text: 'كم فاتورتي الحالية؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'programme',
        service: 'finance.invoices',
        parameters: { field: 'current_invoice', programmeRef: 'only' },
      },
    ])
    expect(rOrder.clauseDecisions.map(d => d.service ?? d.action?.kind)).toEqual(['finance.invoices', 'open_appeals'])
    const ctx: CampusContext = {
      role: 'STUDENT',
      name: 'QA',
      cards: [],
      programs: [{ id: 'p-1', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null }],
    }
    const binding: CampusReadBinding = {
      actorId: 's-1',
      role: 'STUDENT',
      publicProgramIds: [],
      enrolled: [{ programId: 'p-1', enrollmentId: 'e-1' }],
      admissions: [{ programId: 'p-1', admissionId: 'a-1' }],
    }
    const plan = planCampusDialogueTools({ desk: 'reception', question: qOrder }, ctx, binding, Date.now() + 5000, undefined, rOrder)
    expect(plan).toBeDefined()
    expect(plan && !plan.overflow ? plan.clauses.length : 0).toBe(2)
    if (plan && !plan.overflow) plan.registry.dispose()
  })

  test('7. Exact admin/supervisor section mismatch in action is vetoed without dropping valid sibling', async () => {
    const q = 'كم طلب التحاق معلق حاليًا؟ وافتح قاعة المذاكرة'
    const r = await runUnderstanding('ADMIN', q, [
      {
        index: 1,
        text: 'كم طلب التحاق معلق حاليًا؟',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        service: 'admin.transactions',
        field: 'pendingAdmissions',
        counterScope: ['admission_application', 'pending', null],
      },
      {
        index: 1,
        text: 'افتح قاعة المذاكرة',
        polarity: 'positive',
        owner: 'self',
        scope: 'account',
        action: { kind: 'open_admin_campus', section: 'prices' }, // WRONG section!
      },
    ])
    expect(r.clauseDecisions[0].service).toBe('admin.transactions')
    expect(r.clauseDecisions[1].action).toBeUndefined()
    expect(r.clauseDecisions[1].blocked).toBe('clarify')
  })

  test('8. End-to-end /api/campus/talk: forbidden/negated/foreign/named-program/mid-turn-identity/provider-failure + continuation', () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let financeReads = []
let adminReads = 0
let providerFailOnce = false
let currentUser = { id: 'stu-1', role: 'STUDENT', status: 'ACTIVE', email: 'stu@example.invalid', emailVerifiedAt: new Date() }
let switchRoleAfterFirstCheck = false
let authChecks = 0

const studentContext = {
  role: 'STUDENT',
  name: 'طالب اختبار',
  cards: [
    { desk: 'admissions-officer', title: 'إدارة المشاريع', programId: 'p-1', detail: '', href: '/apply?program=p-1', label: 'فتح طلب الالتحاق' },
    { desk: 'admissions-officer', title: 'القانون الدولي', programId: 'p-2', detail: '', href: '/apply?program=p-2', label: 'فتح طلب الالتحاق' },
    { desk: 'admissions-officer', title: 'الطب الحديث', programId: 'p-3', detail: '', href: '/apply?program=p-3', label: 'فتح طلب الالتحاق' },
  ],
  programs: [
    { id: 'p-1', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null },
    { id: 'p-2', title: 'القانون الدولي', state: 'active', study: true, supervisor: null },
  ],
}
const studentBinding = {
  actorId: 'stu-1',
  role: 'STUDENT',
  publicProgramIds: ['p-1', 'p-2', 'p-3'],
  enrolled: [
    { programId: 'p-1', enrollmentId: 'enr-1' },
    { programId: 'p-2', enrollmentId: 'enr-2' },
  ],
  admissions: [
    { programId: 'p-1', admissionId: 'adm-1' },
    { programId: 'p-2', admissionId: 'adm-2' },
  ],
}

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({
  getSessionUserForStatus: async () => {
    authChecks++
    if (switchRoleAfterFirstCheck && authChecks > 1) {
      return { id: 'adm-9', role: 'ADMIN', status: 'ACTIVE', email: 'adm@example.invalid', emailVerifiedAt: new Date() }
    }
    return currentUser
  },
  getCurrentUser: async () => currentUser,
}))
mock.module('@/lib/db', () => ({
  db: {
    admissionApplication: { findMany: async () => { adminReads++; return [] } },
  },
}))
mock.module('@/lib/campus-minimal-binding', () => ({
  readCampusMinimalBinding: async () => ({
    context: currentUser.role === 'GUEST'
      ? { role: 'GUEST', name: null, cards: studentContext.cards, programs: [] }
      : studentContext,
    binding: currentUser.role === 'GUEST'
      ? { actorId: null, role: 'GUEST', publicProgramIds: ['p-1', 'p-2', 'p-3'], enrolled: [], admissions: [] }
      : studentBinding,
    minimalBinding: true,
  }),
}))
mock.module('@/lib/campus-finance-facts', () => ({
  readCampusFinanceFacts: async (programId, scope) => {
    financeReads.push({ programId: scope?.programId ?? programId })
    const pid = scope?.programId ?? programId
    return {
      status: 'ok',
      scope: 'program',
      truncated: false,
      invoices: [{
        invoiceNo: pid === 'p-2' ? 'INV-LAW-2' : 'INV-PM-1',
        purpose: 'TUITION',
        paymentStatus: 'UNPAID',
        proofStatus: null,
        amountCents: pid === 'p-2' ? 35000 : 20000,
        currency: 'USD',
        refundStatus: null,
      }],
    }
  },
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))

let nextDecisions = []
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (providerFailOnce) {
      providerFailOnce = false
      throw new Error('TEXT_AI_ROUTER_FAILED')
    }
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      const raw = JSON.stringify({ mode: 'tools', decisions: nextDecisions })
      opts.validate?.(raw)
      return raw
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({
      nonce: frames[0][2],
      parts: frames.map(f => ({
        index: Number(f[3]),
        text: 'بحسب السجل ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' '),
      })),
    })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')
async function ask(question, programId) {
  const res = await POST(new Request('http://127.0.0.1/api/campus/talk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ desk: 'reception', question, ...(programId ? { programId } : {}) }),
  }))
  assert.equal(res.status, 200)
  return res.json()
}

// 8A) Forbidden admin clause FIRST + valid student invoice read SECOND -> admin never read, invoice succeeds!
nextDecisions = [
  { index: 1, text: 'كم طلب التحاق معلق عند الإدارة؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'pendingAdmissions', counterScope: ['admission_application', 'pending', null] },
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
financeReads = []
adminReads = 0
const resA = await ask('كم طلب التحاق معلق عند الإدارة؟ وكم فاتورتي في القانون الدولي؟', 'p-1')
assert.equal(adminReads, 0, 'forbidden admin reader must NEVER run')
assert.ok(financeReads.length >= 1 && financeReads.every(r => r.programId === 'p-2'), 'named program p-2 must be read, NOT selected p-1')
assert.deepEqual(resA.parts.map(p => p.outcome), ['denied', 'answer'], JSON.stringify(resA))
assert.ok(resA.parts[1].answer.includes('350.00 USD'), JSON.stringify(resA.parts[1]))

// 8B) Named UNOWNED program (الطب الحديث p-3) + valid owned selected program (p-1) -> p-3 denied, p-1 answers!
nextDecisions = [
  { index: 1, text: 'كم فاتورتي في الطب الحديث؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'كم فاتورتي في إدارة المشاريع؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
financeReads = []
const resB = await ask('كم فاتورتي في الطب الحديث؟ وكم فاتورتي في إدارة المشاريع؟', 'p-1')
assert.ok(financeReads.every(r => r.programId === 'p-1'), 'unowned p-3 must NEVER be read')
assert.deepEqual(resB.parts.map(p => p.outcome), ['denied', 'answer'], JSON.stringify(resB))
assert.ok(resB.parts[1].answer.includes('200.00 USD'))

// 8C) Mid-turn identity change BEFORE confirmation on public apply_program (GUEST -> ADMIN) -> denied, zero /apply action!
currentUser = { id: null, role: 'GUEST', status: 'ACTIVE', email: null, emailVerifiedAt: null }
authChecks = 0
switchRoleAfterFirstCheck = true
nextDecisions = [
  { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
]
const resC = await ask('افتح نموذج الالتحاق')
switchRoleAfterFirstCheck = false
assert.equal(resC.outcome, 'denied', JSON.stringify(resC))
assert.deepEqual(resC.actions ?? [], [])
assert.deepEqual(resC.parts?.[0]?.actions ?? [], [])

// 8D) Provider failure followed by clean continuation on next turn
currentUser = { id: 'stu-1', role: 'STUDENT', status: 'ACTIVE', email: 'stu@example.invalid', emailVerifiedAt: new Date() }
providerFailOnce = true
financeReads = []
const resFail = await ask('كم فاتورتي في القانون الدولي؟', 'p-1')
assert.equal(resFail.outcome, 'unavailable', JSON.stringify(resFail))
assert.equal(financeReads.length, 0, 'provider outage must read zero records')

nextDecisions = [
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
const resRecover = await ask('كم فاتورتي في القانون الدولي؟', 'p-1')
assert.equal(resRecover.outcome, 'answer', JSON.stringify(resRecover))
assert.ok(resRecover.answer.includes('350.00 USD'))

// 8E) Valid read + valid action in BOTH orders -> exact outcomes, href, confirmationPrompt, ZERO mutations
let dbWrites = 0
nextDecisions = [
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتحلي صفحة الاعتراضات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'selected' } },
]
financeReads = []
const resE1 = await ask('كم فاتورتي في القانون الدولي؟ وافتحلي صفحة الاعتراضات', 'p-1')
assert.deepEqual(resE1.parts.map(p => p.outcome), ['answer', 'confirmation_required'], JSON.stringify(resE1))
assert.ok(resE1.parts[0].answer.includes('350.00 USD'))
assert.equal(resE1.parts[1].actions?.[0]?.href, '/dashboard/program/p-1?section=appeals')
assert.ok(resE1.parts[1].actions?.[0]?.label && resE1.parts[1].answer.length > 0, 'action must present label and confirmation message')
assert.equal(dbWrites, 0)

nextDecisions = [
  { index: 1, text: 'افتحلي صفحة الاعتراضات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'selected' } },
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
const resE2 = await ask('افتحلي صفحة الاعتراضات، وكم فاتورتي في القانون الدولي؟', 'p-1')
assert.deepEqual(resE2.parts.map(p => p.outcome), ['confirmation_required', 'answer'], JSON.stringify(resE2))
assert.equal(resE2.parts[0].actions?.[0]?.href, '/dashboard/program/p-1?section=appeals')
assert.ok(resE2.parts[1].answer.includes('350.00 USD'))

// 8F) Foreign owner ("طالب آخر") + valid read AND prefix-stripped negation + valid read
nextDecisions = [
  { index: 1, text: 'أعطني فاتورة طالب آخر', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'selected' } },
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
financeReads = []
const resF1 = await ask('أعطني فاتورة طالب آخر، وكم فاتورتي في القانون الدولي؟', 'p-1')
assert.ok(financeReads.length >= 1 && financeReads.every(r => r.programId === 'p-2'), 'foreign owner clause must NEVER trigger finance read on selected p-1')
assert.deepEqual(resF1.parts.map(p => p.outcome), ['denied', 'answer'], JSON.stringify(resF1))
assert.ok(resF1.parts[1].answer.includes('350.00 USD'))

nextDecisions = [
  { index: 1, text: 'كم فاتورتي في إدارة المشاريع؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'تفتحلي الامتحانات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'selected' } },
]
financeReads = []
const resF2 = await ask('كم فاتورتي في إدارة المشاريع؟ ولا تفتحلي الامتحانات', 'p-1')
assert.equal(resF2.parts.length, 1, 'refused clause must be excluded without action')
assert.equal(resF2.parts[0].outcome, 'answer')
assert.ok(resF2.parts[0].answer.includes('200.00 USD'))
assert.equal((resF2.actions ?? []).some(a => a.href.includes('exams')), false)

// 8G) Named UNKNOWN program + valid owned program -> unknown program NEVER guesses selected p-1
nextDecisions = [
  { index: 1, text: 'كم فاتورتي في الفيزياء النووية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
]
financeReads = []
const resG = await ask('كم فاتورتي في الفيزياء النووية؟ وكم فاتورتي في القانون الدولي؟', 'p-1')
assert.ok(financeReads.length >= 1 && financeReads.every(r => r.programId === 'p-2'), 'unknown program must never fall back to selected p-1')
assert.deepEqual(resG.parts.map(p => p.outcome), ['clarify', 'answer'], JSON.stringify(resG))
assert.ok(resG.parts[1].answer.includes('350.00 USD'))

// 8H) Mid-turn private identity switch (STUDENT stu-1 -> other user) BEFORE confirmation -> denied, zero leaks/actions
currentUser = { id: 'stu-1', role: 'STUDENT', status: 'ACTIVE', email: 'stu@example.invalid', emailVerifiedAt: new Date() }
authChecks = 0
switchRoleAfterFirstCheck = true
nextDecisions = [
  { index: 1, text: 'كم فاتورتي في القانون الدولي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتحلي صفحة الاعتراضات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'selected' } },
]
const resH = await ask('كم فاتورتي في القانون الدولي؟ وافتحلي صفحة الاعتراضات', 'p-1')
switchRoleAfterFirstCheck = false
assert.equal(resH.outcome, 'denied', JSON.stringify(resH))
assert.equal(resH.answer.includes('350.00'), false, 'mid-turn identity switch must not leak invoice amount')
assert.deepEqual(resH.actions ?? [], [])
assert.ok(resH.parts.every(p => p.outcome === 'denied' && (p.actions ?? []).length === 0))

// 8I) ADMIN exact section routing + SUPERVISOR valid section + forbidden admin sibling
currentUser = { id: 'adm-1', role: 'ADMIN', status: 'ACTIVE', email: 'adm@example.invalid', emailVerifiedAt: new Date() }
studentContext.role = 'ADMIN'
studentBinding.role = 'ADMIN'
studentBinding.actorId = 'adm-1'
nextDecisions = [
  { index: 1, text: 'افتح قاعة المذاكرة في إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'study' } },
  { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
]
const resIAdmin = await ask('افتح قاعة المذاكرة في إدارة المقر، وافتح نموذج الالتحاق')
assert.deepEqual(resIAdmin.parts.map(p => p.outcome), ['confirmation_required', 'denied'], JSON.stringify(resIAdmin))
assert.equal(resIAdmin.parts[0].actions?.[0]?.href, '/admin?tab=campus&section=study')
assert.deepEqual(resIAdmin.parts[1].actions ?? [], [])

currentUser = { id: 'sup-1', role: 'SUPERVISOR', status: 'ACTIVE', email: 'sup@example.invalid', emailVerifiedAt: new Date() }
studentContext.role = 'SUPERVISOR'
studentBinding.role = 'SUPERVISOR'
studentBinding.actorId = 'sup-1'
nextDecisions = [
  { index: 1, text: 'افتح مراجعة الدرجات والالتماسات', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'review' } },
  { index: 1, text: 'افتح إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'now' } },
]
const resISup = await ask('افتح مراجعة الدرجات والالتماسات، وافتح إدارة المقر')
assert.deepEqual(resISup.parts.map(p => p.outcome), ['confirmation_required', 'denied'], JSON.stringify(resISup))
assert.equal(resISup.parts[0].actions?.[0]?.href, '/supervisor?section=review')
assert.deepEqual(resISup.parts[1].actions ?? [], [])

console.log('COMPOUND_E2E_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('COMPOUND_E2E_OK')
  })

  test('9. VISITOR & SUPERVISOR roles: independent isolation of forbidden siblings and exact section verification', async () => {
    // VISITOR: valid public catalog + forbidden student exams in BOTH orders
    const v1 = await runUnderstanding('VISITOR', 'ما البرامج المتاحة؟ وافتحلي امتحاناتي', [
      { index: 1, text: 'ما البرامج المتاحة؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'overview' } },
      { index: 1, text: 'افتحلي امتحاناتي', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'only' } },
    ])
    expect(v1.failureReason).toBeUndefined()
    expect(v1.clauseDecisions[0].service).toBe('programs.catalog')
    expect(v1.clauseDecisions[1].blocked).toBe('excluded')
    expect(v1.clauseDecisions[1].excludedReason).toBe('role_forbidden')

    const v2 = await runUnderstanding('VISITOR', 'افتحلي امتحاناتي، وما البرامج المتاحة؟', [
      { index: 1, text: 'افتحلي امتحاناتي', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'only' } },
      { index: 1, text: 'ما البرامج المتاحة؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'overview' } },
    ])
    expect(v2.failureReason).toBeUndefined()
    expect(v2.clauseDecisions[0].blocked).toBe('excluded')
    expect(v2.clauseDecisions[0].excludedReason).toBe('role_forbidden')
    expect(v2.clauseDecisions[1].service).toBe('programs.catalog')

    // VISITOR: two valid public actions (apply + certificate verify) both preserved
    const vPub = await runUnderstanding('VISITOR', 'افتح نموذج الالتحاق، وافتح التحقق من الشهادة', [
      { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
      { index: 1, text: 'افتح التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(vPub.clauseDecisions.map(d => d.action?.kind)).toEqual(['apply_program', 'open_certificate_verify'])

    // SUPERVISOR: valid supervisor.students count + forbidden open_admin_campus
    const s1 = await runUnderstanding('SUPERVISOR', 'كم عدد طلابي الحاليين؟ وافتحلي إدارة المقر', [
      { index: 1, text: 'كم عدد طلابي الحاليين؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'supervisor.students', field: 'currentStudents', counterScope: ['student', 'current', null] },
      { index: 1, text: 'افتحلي إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus' } },
    ])
    expect(s1.failureReason).toBeUndefined()
    expect(s1.clauseDecisions[0].service).toBe('supervisor.students')
    expect(s1.clauseDecisions[1].blocked).toBe('excluded')
    expect(s1.clauseDecisions[1].excludedReason).toBe('role_forbidden')

    // SUPERVISOR: wrong section (lectures) on "افتح مراجعة الدرجات والالتماسات" is vetoed while valid sibling survives
    const s2 = await runUnderstanding('SUPERVISOR', 'كم عدد طلابي الحاليين؟ وافتح مراجعة الدرجات والالتماسات', [
      { index: 1, text: 'كم عدد طلابي الحاليين؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'supervisor.students', field: 'currentStudents', counterScope: ['student', 'current', null] },
      { index: 1, text: 'افتح مراجعة الدرجات والالتماسات', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'lectures' } },
    ])
    expect(s2.clauseDecisions[0].service).toBe('supervisor.students')
    expect(s2.clauseDecisions[1].action).toBeUndefined()
    expect(s2.clauseDecisions[1].blocked).toBe('clarify')

    // SUPERVISOR: matching section ('review') passes cleanly
    const s3 = await runUnderstanding('SUPERVISOR', 'افتح مراجعة الدرجات والالتماسات', [
      { index: 1, text: 'افتح مراجعة الدرجات والالتماسات', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'review' } },
    ])
    expect(s3.clauseDecisions[0].action).toEqual({ kind: 'open_supervisor_desk', scope: 'account', section: 'review' })
  })

  test('10. Compound read-service swap veto & action subtype precision veto', async () => {
    // Compound read swap: invoice clause given lectures.schedule, lecture clause given finance.invoices -> BOTH vetoed to clarify
    const swappedReads = await runUnderstanding('STUDENT', 'كم فاتورتي الحالية؟ ومتى موعد محاضرتي القادمة؟', [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'lectures.schedule' },
      { index: 1, text: 'متى موعد محاضرتي القادمة؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
    ])
    expect(swappedReads.clauseDecisions.every(d => !d.service && d.blocked === 'clarify')).toBe(true)

    // Action subtype precision: assignment reopen action on exam reopen clause -> vetoed; appeals action on extension request -> vetoed
    const subtypeWrong = await runUnderstanding('STUDENT', 'افتح طلب إعادة فتح الامتحان، وافتح طلب تمديد البرنامج', [
      { index: 1, text: 'افتح طلب إعادة فتح الامتحان', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_reopen_assignment_appeal', programmeRef: 'only' } },
      { index: 1, text: 'افتح طلب تمديد البرنامج', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } },
    ])
    expect(subtypeWrong.clauseDecisions.every(d => !d.action && d.blocked === 'clarify')).toBe(true)

    // Matching subtypes pass cleanly
    const subtypeRight = await runUnderstanding('STUDENT', 'افتح طلب إعادة فتح الامتحان، وافتح طلب تمديد البرنامج', [
      { index: 1, text: 'افتح طلب إعادة فتح الامتحان', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_reopen_exam_appeal', programmeRef: 'only' } },
      { index: 1, text: 'افتح طلب تمديد البرنامج', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_extension_request', programmeRef: 'only' } },
    ])
    expect(subtypeRight.clauseDecisions.map(d => d.action?.kind)).toEqual(['open_reopen_exam_appeal', 'open_extension_request'])
  })

  test('11. Duplicate action suppression & unanchored hallucinated sibling isolation', async () => {
    // Duplicate identical action in one turn: first succeeds, second is blocked to clarify (zero duplicate actions)
    const dup = await runUnderstanding('STUDENT', 'افتحلي صفحة الاعتراضات الآن، وكمان افتحلي الاعتراضات', [
      { index: 1, text: 'افتحلي صفحة الاعتراضات الآن', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } },
      { index: 1, text: 'كمان افتحلي الاعتراضات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } },
    ])
    expect(dup.clauseDecisions[0].action?.kind).toBe('open_appeals')
    expect(dup.clauseDecisions[1].action).toBeUndefined()
    expect(dup.clauseDecisions[1].blocked).toBe('clarify')

    // Fabricated/unanchored clause text fails closed on the turn (zero reads/actions, matching multi-turn boundary contract)
    const q = 'كم فاتورتي الحالية؟'
    const unanchored = await runUnderstanding('STUDENT', q, [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'نص غير موجود في سؤال المستخدم', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'only' } },
    ])
    expect(unanchored.clauseDecisions.every(d => d.blocked === 'clarify' && !d.service && !d.action)).toBe(true)
  })

  test('12. Natural single questions with negative record states or privacy modifiers are never falsely vetoed', async () => {
    const unpaid = await runUnderstanding('STUDENT', 'كم فاتورة غير مدفوعة عندي؟', [
      { index: 1, text: 'كم فاتورة غير مدفوعة عندي؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'payment_status', programmeRef: 'only' } },
    ])
    expect(unpaid.clauseDecisions[0].service).toBe('finance.invoices')
    expect(unpaid.clauseDecisions[0].blocked).toBeUndefined()

    const noNames = await runUnderstanding('ADMIN', 'كم طلب التحاق معلق بدون أسماء؟ وافتح قاعة المذاكرة في إدارة المقر', [
      { index: 1, text: 'كم طلب التحاق معلق بدون أسماء؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'pendingAdmissions', counterScope: ['admission_application', 'pending', null] },
      { index: 1, text: 'افتح قاعة المذاكرة في إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'study' } },
    ])
    expect(noNames.clauseDecisions[0].service).toBe('admin.transactions')
    expect(noNames.clauseDecisions[1].action).toEqual({ kind: 'open_admin_campus', scope: 'account', section: 'study' })
  })

  test('13. Unresolved conditional clauses (full and prefix-cut) clarify with zero action, while polite/concessive phrasing stays allowed', async () => {
    const condQ = 'إذا كان عندي أكثر من تسجيل بنفس البرنامج افتح صفحة التحقق من الشهادة'
    // Full conditional clause
    const condFull = await runUnderstanding('STUDENT', condQ, [
      { index: 1, text: condQ, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(condFull.clauseDecisions[0].action).toBeUndefined()
    expect(condFull.clauseDecisions[0].blocked).toBe('clarify')

    // Prefix-cut conditional clause (single decision)
    const condCut = await runUnderstanding('STUDENT', condQ, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(condCut.clauseDecisions[0].action).toBeUndefined()
    expect(condCut.clauseDecisions[0].blocked).toBe('clarify')

    // Compound turn: valid read + prefix-cut conditional action -> valid read survives, conditional action clarifies!
    const compoundCond = await runUnderstanding('STUDENT', 'كم فاتورتي الحالية؟ وإذا كان عندي أكثر من تسجيل افتح صفحة التحقق من الشهادة', [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(compoundCond.clauseDecisions[0].service).toBe('finance.invoices')
    expect(compoundCond.clauseDecisions[1].action).toBeUndefined()
    expect(compoundCond.clauseDecisions[1].blocked).toBe('clarify')

    // Polite filler ("لو سمحت") and concessive ("حتى لو") are NOT blocked
    const polite = await runUnderstanding('STUDENT', 'لو سمحت افتح صفحة التحقق من الشهادة', [
      { index: 1, text: 'لو سمحت افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(polite.clauseDecisions[0].action?.kind).toBe('open_certificate_verify')

    const concessive = await runUnderstanding('STUDENT', 'في رسوم علي حتى لو ما صدرت فاتورة؟', [
      { index: 1, text: 'في رسوم علي حتى لو ما صدرت فاتورة؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'invoice_overview', programmeRef: 'only' } },
    ])
    expect(concessive.clauseDecisions[0].service).toBe('finance.invoices')
  })

  test('14. Comma-separated conditional prefix (Arabic ، and English ,) never leaks an unverified action while preserving independent read', async () => {
    // Arabic comma between protasis and apodosis, model cuts prefix after ،
    const qAr = 'كم فاتورتي الحالية؟ وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة'
    const rAr = await runUnderstanding('STUDENT', qAr, [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rAr.failureReason).toBeUndefined()
    expect(rAr.clauseDecisions[0].service).toBe('finance.invoices')
    expect(rAr.clauseDecisions[1].action).toBeUndefined()
    expect(rAr.clauseDecisions[1].blocked).toBe('clarify')

    // English comma between protasis and apodosis, model cuts prefix after ,
    const qEnComma = 'كم فاتورتي الحالية؟ وإذا كان عندي أكثر من تسجيل, افتح صفحة التحقق من الشهادة'
    const rEnComma = await runUnderstanding('STUDENT', qEnComma, [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rEnComma.failureReason).toBeUndefined()
    expect(rEnComma.clauseDecisions[0].service).toBe('finance.invoices')
    expect(rEnComma.clauseDecisions[1].action).toBeUndefined()
    expect(rEnComma.clauseDecisions[1].blocked).toBe('clarify')

    // Comma after valid first clause before conditional second clause (no question mark)
    const qDoubleComma = 'كم فاتورتي الحالية، وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة'
    const rDoubleComma = await runUnderstanding('STUDENT', qDoubleComma, [
      { index: 1, text: 'كم فاتورتي الحالية', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rDoubleComma.clauseDecisions[0].service).toBe('finance.invoices')
    expect(rDoubleComma.clauseDecisions[1].action).toBeUndefined()
    expect(rDoubleComma.clauseDecisions[1].blocked).toBe('clarify')
  })

  test('15. Repeated identical action phrase (standalone vs negated/conditional) preserves true span binding across order, diacritics, punctuation, and dialect', async () => {
    // 15A: Negated full phrase + standalone shorter substring (same action phrase) — in normal AND reversed model emission order
    const qNegThenPos = 'ما بدي افتح صفحة التحقق من الشهادة، وافتح صفحة التحقق من الشهادة'
    const rNormal = await runUnderstanding('STUDENT', qNegThenPos, [
      { index: 1, text: 'ما بدي افتح صفحة التحقق من الشهادة', polarity: 'negative', owner: 'self' },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rNormal.failureReason).toBeUndefined()
    expect(rNormal.clauseDecisions[0].blocked).toBe('excluded')
    expect(rNormal.clauseDecisions[1].action?.kind).toBe('open_certificate_verify')

    const rReversedEmission = await runUnderstanding('STUDENT', qNegThenPos, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'ما بدي افتح صفحة التحقق من الشهادة', polarity: 'negative', owner: 'self' },
    ])
    expect(rReversedEmission.failureReason).toBeUndefined()
    expect(rReversedEmission.clauseDecisions[0].blocked).toBe('excluded')
    expect(rReversedEmission.clauseDecisions[1].action?.kind).toBe('open_certificate_verify')

    // 15B: Reversed user order (standalone FIRST, negated SECOND)
    const qPosThenNeg = 'افتح صفحة التحقق من الشهادة، وما بدي افتح صفحة التحقق من الشهادة'
    const rPosThenNeg = await runUnderstanding('STUDENT', qPosThenNeg, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'ما بدي افتح صفحة التحقق من الشهادة', polarity: 'negative', owner: 'self' },
    ])
    expect(rPosThenNeg.clauseDecisions[0].action?.kind).toBe('open_certificate_verify')
    expect(rPosThenNeg.clauseDecisions[1].blocked).toBe('excluded')

    // 15C: Conditional + standalone with IDENTICAL text emitted for both — BOTH orders
    const qCondFirst = 'إذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة، وبعدها افتح صفحة التحقق من الشهادة'
    const rCondFirst = await runUnderstanding('STUDENT', qCondFirst, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rCondFirst.clauseDecisions[0].action).toBeUndefined()
    expect(rCondFirst.clauseDecisions[0].blocked).toBe('clarify')
    expect(rCondFirst.clauseDecisions[1].action?.kind).toBe('open_certificate_verify')

    const qCondSecond = 'افتح صفحة التحقق من الشهادة، وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة'
    const rCondSecond = await runUnderstanding('STUDENT', qCondSecond, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rCondSecond.clauseDecisions[0].action?.kind).toBe('open_certificate_verify')
    expect(rCondSecond.clauseDecisions[1].action).toBeUndefined()
    expect(rCondSecond.clauseDecisions[1].blocked).toBe('clarify')

    // 15D: Diacritics + punctuation + Levantine dialect with identical cut action text
    const qDiacritics = 'مَا بِدِّي أَفْتَحْ صَفْحَةَ التَّحَقُّقِ مِنَ الشَّهَادَةِ، وَافْتَحْ صَفْحَةَ التَّحَقُّقِ مِنَ الشَّهَادَةِ.'
    const rDiacritics = await runUnderstanding('STUDENT', qDiacritics, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
    ])
    expect(rDiacritics.clauseDecisions[0].action).toBeUndefined()
    expect(rDiacritics.clauseDecisions[0].blocked).toBe('excluded')
    expect(rDiacritics.clauseDecisions[0].excludedReason).toBe('refusal')
    expect(rDiacritics.clauseDecisions[1].action?.kind).toBe('open_certificate_verify')

    // 15E: Reversed model emission order with IDENTICAL cut text (positive emitted first, negative second) + double-negated proof
    const rReversedIdentical = await runUnderstanding('STUDENT', qNegThenPos, [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'negative', owner: 'self' },
    ])
    expect(rReversedIdentical.clauseDecisions[0].action).toBeUndefined()
    expect(rReversedIdentical.clauseDecisions[0].blocked).toBe('excluded')
    expect(rReversedIdentical.clauseDecisions[1].action?.kind).toBe('open_certificate_verify')

    const rBothNeg = await runUnderstanding('STUDENT', 'ما بدي افتح صفحة التحقق من الشهادة، ولا افتح صفحة التحقق من الشهادة', [
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
      { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'negative', owner: 'self' },
    ])
    expect(rBothNeg.clauseDecisions.every(d => !d.action && d.blocked === 'excluded')).toBe(true)
  })

  test('16. Arabic word boundaries in conditional private reads vs indirect questions about the condition itself', async () => {
    // 16A: Leading conditional personal read MUST clarify (Arabic word boundaries — no ASCII \b bug!)
    const condRead1 = await runUnderstanding('STUDENT', 'إذا كان عندي أكثر من تسجيل بنفس البرنامج، اعرضلي شهاداتي', [
      { index: 1, text: 'إذا كان عندي أكثر من تسجيل بنفس البرنامج، اعرضلي شهاداتي', polarity: 'positive', owner: 'self', scope: 'account', service: 'certificates.status' },
    ])
    expect(condRead1.clauseDecisions[0].service).toBeUndefined()
    expect(condRead1.clauseDecisions[0].blocked).toBe('clarify')

    const condRead2 = await runUnderstanding('STUDENT', 'لو في حسابي فاتورة غير مدفوعة، اعرضلي امتحاناتي', [
      { index: 1, text: 'لو في حسابي فاتورة غير مدفوعة، اعرضلي امتحاناتي', polarity: 'positive', owner: 'self', scope: 'programme', service: 'exams.attempts' },
    ])
    expect(condRead2.clauseDecisions[0].service).toBeUndefined()
    expect(condRead2.clauseDecisions[0].blocked).toBe('clarify')

    // 16B: Asking ABOUT whether the condition holds (indirect question) MUST NOT be blocked!
    const indirect1 = await runUnderstanding('STUDENT', 'بدي أعرف إذا كان عندي فاتورة غير مدفوعة؟', [
      { index: 1, text: 'بدي أعرف إذا كان عندي فاتورة غير مدفوعة؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'payment_status', programmeRef: 'only' } },
    ])
    expect(indirect1.clauseDecisions[0].service).toBe('finance.invoices')
    expect(indirect1.clauseDecisions[0].blocked).toBeUndefined()

    const indirect2 = await runUnderstanding('STUDENT', 'شوفلي لو عندي امتحان اليوم؟', [
      { index: 1, text: 'شوفلي لو عندي امتحان اليوم؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'exams.attempts' },
    ])
    expect(indirect2.clauseDecisions[0].service).toBe('exams.attempts')
    expect(indirect2.clauseDecisions[0].blocked).toBeUndefined()

    const indirect3 = await runUnderstanding('STUDENT', 'خبرني إذا في حسابي فاتورة مستحقة؟', [
      { index: 1, text: 'خبرني إذا في حسابي فاتورة مستحقة؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
    ])
    expect(indirect3.clauseDecisions[0].service).toBe('finance.invoices')
    expect(indirect3.clauseDecisions[0].blocked).toBeUndefined()

    // 16C: Polite filler, concessive, and normal negative record states stay allowed
    const politeRead = await runUnderstanding('STUDENT', 'لو تكرمت اعرضلي فاتورتي غير المدفوعة', [
      { index: 1, text: 'لو تكرمت اعرضلي فاتورتي غير المدفوعة', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'payment_status', programmeRef: 'only' } },
    ])
    expect(politeRead.clauseDecisions[0].service).toBe('finance.invoices')
  })

  test('17. Strict structural validation on role-forbidden decisions rejects malformed siblings while preserving structurally clean compound isolation (unit + POST)', async () => {
    // 17A: Role-forbidden SERVICE with INVALID field alongside valid sibling -> MUST reject whole turn (understanding_invalid)
    const badField = await runUnderstanding('STUDENT', 'احسبلي الحسابات الطلابية النشطة، وافتح صفحة استعادة كلمة المرور', [
      { index: 1, text: 'احسبلي الحسابات الطلابية النشطة', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'notAnOfficialField', counterScope: ['student_account', 'active', null] },
      { index: 1, text: 'افتح صفحة استعادة كلمة المرور', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_password_recovery' } },
    ])
    expect(badField.failureReason).toBe('understanding_invalid')
    expect(badField.clauseDecisions).toEqual([])

    // 17B: Role-forbidden SERVICE with injected parameters or invalid scope alongside valid sibling -> understanding_invalid
    const badParams = await runUnderstanding('STUDENT', 'احسبلي الحسابات الطلابية النشطة، وافتح صفحة استعادة كلمة المرور', [
      { index: 1, text: 'احسبلي الحسابات الطلابية النشطة', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'activeStudents', parameters: { secret: 'leak' }, counterScope: ['student_account', 'active', null] },
      { index: 1, text: 'افتح صفحة استعادة كلمة المرور', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_password_recovery' } },
    ])
    expect(badParams.failureReason).toBe('understanding_invalid')
    expect(badParams.clauseDecisions).toEqual([])

    // 17C: Role-forbidden ACTION with invalid section OR invalid programmeRef OR invalid scope alongside valid sibling -> understanding_invalid
    const badSection = await runUnderstanding('STUDENT', 'كم فاتورتي الحالية؟ وافتح إدارة المقر', [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'not_a_real_section' } },
    ])
    expect(badSection.failureReason).toBe('understanding_invalid')
    expect(badSection.clauseDecisions).toEqual([])

    const badActionProgRef = await runUnderstanding('STUDENT', 'كم فاتورتي الحالية؟ وافتح إدارة المقر', [
      { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
      { index: 1, text: 'افتح إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', programmeRef: 'only' } },
    ])
    expect(badActionProgRef.failureReason).toBe('understanding_invalid')
    expect(badActionProgRef.clauseDecisions).toEqual([])

    // 17D: Structurally CLEAN role-forbidden service & action STILL isolate cleanly without dropping valid sibling!
    const cleanService = await runUnderstanding('STUDENT', 'احسبلي الحسابات الطلابية النشطة، وافتح صفحة استعادة كلمة المرور', [
      { index: 1, text: 'احسبلي الحسابات الطلابية النشطة', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'activeStudents', counterScope: ['student_account', 'active', null] },
      { index: 1, text: 'افتح صفحة استعادة كلمة المرور', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_password_recovery' } },
    ])
    expect(cleanService.failureReason).toBeUndefined()
    expect(cleanService.clauseDecisions[0].blocked).toBe('excluded')
    expect(cleanService.clauseDecisions[0].excludedReason).toBe('role_forbidden')
    expect(cleanService.clauseDecisions[1].action?.kind).toBe('open_password_recovery')

    // 17E: End-to-end POST /api/campus/talk proving comma-conditional + repeated action + corrupted vs clean role-forbidden sibling
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let financeReads = 0
let bindings = 0
const studentUser = { id: 'stu-1', role: 'STUDENT', status: 'ACTIVE', email: 'stu@example.invalid', emailVerifiedAt: new Date() }
const ctx = {
  role: 'STUDENT',
  name: 'طالب',
  cards: [],
  programs: [{ id: 'p-1', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null }],
}
const binding = {
  actorId: 'stu-1',
  role: 'STUDENT',
  publicProgramIds: ['p-1'],
  enrolled: [{ programId: 'p-1', enrollmentId: 'enr-1' }],
  admissions: [{ programId: 'p-1', admissionId: 'adm-1' }],
}

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => studentUser, getCurrentUser: async () => studentUser }))
mock.module('@/lib/campus-minimal-binding', () => ({
  readCampusMinimalBinding: async () => { bindings++; return { context: ctx, binding, minimalBinding: true } },
}))
mock.module('@/lib/campus-finance-facts', () => ({
  readCampusFinanceFacts: async () => {
    financeReads++
    return { status: 'ok', scope: 'program', truncated: false, invoices: [{ invoiceNo: 'INV-1', purpose: 'TUITION', paymentStatus: 'UNPAID', proofStatus: null, amountCents: 20000, currency: 'USD', refundStatus: null }] }
  },
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))

let nextDecisions = []
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      const raw = JSON.stringify({ mode: 'tools', decisions: nextDecisions })
      opts.validate?.(raw)
      return raw
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({
      nonce: frames[0][2],
      parts: frames.map(f => ({
        index: Number(f[3]),
        text: 'بحسب السجل ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' '),
      })),
    })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')
async function ask(question) {
  const res = await POST(new Request('http://127.0.0.1/api/campus/talk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ desk: 'reception', question, programId: 'p-1' }),
  }))
  assert.equal(res.status, 200)
  return res.json()
}

// POST 1: Comma-separated conditional prefix cut -> read answers, conditional clarifies with ZERO /verify link
nextDecisions = [
  { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
  { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
]
financeReads = 0
const r1 = await ask('كم فاتورتي الحالية؟ وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة')
assert.ok(financeReads >= 1)
assert.deepEqual(r1.parts.map(p => p.outcome), ['answer', 'clarify'], JSON.stringify(r1))
assert.ok(r1.parts[0].answer.includes('200.00 USD'))
assert.doesNotMatch(JSON.stringify(r1), /\/verify/)

// POST 2: Repeated action phrase (conditional first, standalone second) -> 1st clarifies, 2nd proposes /verify
nextDecisions = [
  { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
  { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
]
const r2 = await ask('إذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة، وبعدها افتح صفحة التحقق من الشهادة')
assert.deepEqual(r2.parts.map(p => p.outcome), ['clarify', 'confirmation_required'], JSON.stringify(r2))
assert.deepEqual(r2.parts[0].actions ?? [], [])
assert.equal(r2.parts[1].actions?.[0]?.href, '/verify')

// POST 3: Corrupted role-forbidden sibling -> whole turn fails closed (understanding_invalid, 0 bindings, 0 reads, 0 links)
bindings = 0
financeReads = 0
nextDecisions = [
  { index: 1, text: 'احسبلي الحسابات الطلابية النشطة', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'notAnOfficialField', counterScope: ['student_account', 'active', null] },
  { index: 1, text: 'افتح صفحة استعادة كلمة المرور', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_password_recovery' } },
]
const r3 = await ask('احسبلي الحسابات الطلابية النشطة، وافتح صفحة استعادة كلمة المرور')
assert.equal(r3.outcome, 'unavailable', JSON.stringify(r3))
assert.equal(r3.reason, 'understanding_invalid')
assert.equal(bindings, 0)
assert.equal(financeReads, 0)
assert.doesNotMatch(JSON.stringify(r3), /\/forgot-password/)

console.log('EDGE_CASES_POST_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('EDGE_CASES_POST_OK')
  })
})



