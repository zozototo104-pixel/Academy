/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'

/**
 * Shared-engine compound acceptance matrix on 093566dd + compound contract.
 *
 * Covers:
 *  - Two-program STUDENT, SUPERVISOR, ADMIN, and VISITOR/GUEST roles
 *  - Multi-part compounds mixing public official catalog info, scoped private
 *    reads (named vs selected program / role counters), and confirmation-gated
 *    service handoffs (including programme-bound plan actions & exact sections)
 *  - Partial reader failure / unavailable sibling isolation
 *  - Negation, comma-separated unresolved conditions, duration-scope veto,
 *    wrong-section veto, and ambiguity-specific clarifications (zero guessing,
 *    zero auto-execution)
 *  - Mid-turn authority/roster revocation right BEFORE delivery
 */

type MatrixResult = {
  ok: boolean
  log: string
}

function runIsolatedPostScenario(script: string): MatrixResult {
  const child = Bun.spawnSync([process.execPath, '-e', script], {
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const log = child.stdout.toString() + child.stderr.toString()
  return { ok: child.exitCode === 0, log }
}

const SHARED_HARNESS = String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

const PUB_ID = 'pub-supply'
const PUB_TITLE = 'إدارة سلاسل الإمداد'
const PROG_A = { id: 'p-alpha', title: 'تصميم الأزياء', state: 'active', study: true, supervisor: null }
const PROG_B = { id: 'p-beta', title: 'هندسة الحاسوب', state: 'active', study: true, supervisor: null }

let activeUser = { id: 'stu-2p', role: 'STUDENT', status: 'ACTIVE', email: 'stu2p@example.invalid', emailVerifiedAt: new Date() }
let nextAuthUser = null
let revokeOnAuthCheck = 0
let authCheckCount = 0
let rosterValidUntilCheck = 999
let rosterChecks = 0
let failFinanceReader = false
let selectedPrograms = [PROG_A, PROG_B]

const reads = { catalog: [], finance: [], admin: [], supervisor: [] }
let unexpected = 0
const stop = label => () => { unexpected++; throw new Error('unexpected:' + label) }

mock.module('next/server', () => ({
  NextResponse: Response,
  NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } },
  after: () => {},
}))
mock.module('@/lib/db', () => ({
  db: new Proxy({}, { get: (_, key) => stop('db.' + String(key)) }),
}))
mock.module('@/lib/campus-catalog-facts', () => ({
  readCampusCatalogFacts: async opts => {
    reads.catalog.push({ focusProgramId: opts?.focusProgramId ?? null, aspect: opts?.aspect ?? null })
    if (opts?.focusProgramId && opts.focusProgramId !== PUB_ID) {
      return { status: 'ok', truncated: false, focusedProgramNotFound: true, programs: [] }
    }
    return {
      status: 'ok',
      truncated: false,
      search: opts?.focusTitles ? { matched: 1, unmatched: 0 } : undefined,
      programs: [{
        title: PUB_TITLE,
        category: 'DIPLOMA',
        trainingHours: 317,
        publishedDurationLabel: '11 شهرًا',
      }],
    }
  },
}))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/campus-context', () => ({ readCampusContext: stop('readCampusContext') }))
mock.module('@/lib/supervisor-records', () => ({ supervisorRecords: stop('supervisorRecords') }))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))

mock.module('@/lib/auth', () => ({
  getSessionUserForStatus: async () => {
    authCheckCount++
    if (revokeOnAuthCheck > 0 && authCheckCount >= revokeOnAuthCheck) {
      return nextAuthUser
    }
    return activeUser
  },
  getCurrentUser: async () => activeUser,
}))

mock.module('@/lib/campus-minimal-binding', () => ({
  readCampusMinimalBinding: async () => {
    const role = activeUser?.role ?? 'GUEST'
    const isStudent = role === 'STUDENT'
    const isSup = role === 'SUPERVISOR'
    const isAdmin = role === 'ADMIN'
    return {
      context: {
        role,
        name: role === 'GUEST' ? null : 'حساب-اختبار',
        admin: isAdmin,
        cards: [
          { desk: 'admissions-officer', programId: PUB_ID, title: PUB_TITLE, detail: '', label: 'فتح طلب الالتحاق', href: '/apply?program=' + PUB_ID },
        ],
        programs: isStudent ? selectedPrograms : [],
        staffFacts: {},
      },
      binding: {
        actorId: activeUser?.id ?? null,
        role,
        publicProgramIds: [PUB_ID],
        enrolled: isStudent ? selectedPrograms.map(p => ({ programId: p.id, enrollmentId: 'enr-' + p.id })) : [],
        admissions: isStudent ? selectedPrograms.map(p => ({ programId: p.id, admissionId: 'adm-' + p.id })) : [],
        ...(isSup ? { supervisorRosterDigest: 'roster-v1', supervisorPrograms: [] } : {}),
      },
      minimalBinding: true,
    }
  },
}))

mock.module('@/lib/campus-finance-facts', () => ({
  readCampusFinanceFacts: async (programId, scope) => {
    const pid = scope?.programId ?? programId
    reads.finance.push({ programId: pid, actorId: scope?.actorId })
    if (failFinanceReader) {
      return { status: 'unavailable', scope: 'program', truncated: false, invoices: [] }
    }
    return {
      status: 'ok',
      scope: 'program',
      truncated: false,
      invoices: [{
        invoiceNo: pid === 'p-beta' ? 'INV-BETA-2' : 'INV-ALPHA-1',
        purpose: 'TUITION',
        paymentStatus: 'UNPAID',
        proofStatus: null,
        amountCents: pid === 'p-beta' ? 42000 : 19000,
        currency: 'USD',
        refundStatus: null,
      }],
    }
  },
}))

const ADMIN_COUNTS = { pendingAdmissions: 12, collectingCohorts: 4 }
mock.module('@/lib/campus-admin-facts', () => ({
  readCampusAdminFields: async (fields, scope) => {
    reads.admin.push({ fields, actorId: scope.actorId, role: scope.role })
    if (scope.role !== 'ADMIN') stop('non-admin-read')()
    return { status: 'ok', counts: Object.fromEntries(fields.map(f => [f, ADMIN_COUNTS[f]])) }
  },
}))

const SUP_COUNTS = { currentStudents: 14, pendingAssignments: 5, unpaidInvoices: 3 }
mock.module('@/lib/campus-supervisor-facts', () => ({
  readCampusSupervisorFields: async (fields, scope) => {
    reads.supervisor.push({ fields, actorId: scope.actorId, role: scope.role })
    if (scope.role !== 'SUPERVISOR') stop('non-supervisor-read')()
    return { status: 'ok', counts: Object.fromEntries(fields.map(f => [f, SUP_COUNTS[f]])) }
  },
  campusSupervisorRosterMatches: async (scope, user) => {
    rosterChecks++
    if (rosterChecks > rosterValidUntilCheck) return false
    return scope.supervisorRosterDigest === 'roster-v1' && user?.id === activeUser?.id
  },
}))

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

async function ask(question, opts = {}) {
  reads.catalog.length = reads.finance.length = reads.admin.length = reads.supervisor.length = 0
  authCheckCount = 0
  rosterChecks = 0
  const res = await POST(new Request('http://127.0.0.1/api/campus/talk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      desk: opts.desk ?? 'reception',
      question,
      ...(opts.programId ? { programId: opts.programId } : {}),
    }),
  }))
  assert.equal(res.status, 200)
  assert.equal(unexpected, 0, 'no unexpected DB/network access allowed')
  const body = await res.json()
  assert.doesNotMatch(JSON.stringify(body), /HIDDEN-999|example\.invalid/)
  return body
}
`

describe('Shared Engine New Compound Acceptance Matrix (093566dd + v3)', () => {
  test('M1. Two-program STUDENT: 3-part compound (public catalog + named p-beta invoice + named p-alpha plan action with programId)', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم فاتورتي في هندسة الحاسوب؟ وافتحلي صفحة فواتير برنامج تصميم الأزياء'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم فاتورتي في هندسة الحاسوب؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتحلي صفحة فواتير برنامج تصميم الأزياء', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_payments', programmeRef: 'named' } },
]
const body = await ask(q, { programId: 'p-alpha' })
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'answer', 'confirmation_required'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا') && body.parts[0].answer.includes('317'))
assert.ok(body.parts[1].answer.includes('420.00 USD'), JSON.stringify(body.parts[1]))
assert.ok(reads.finance.length >= 1 && reads.finance.every(r => r.programId === 'p-beta'), 'must read named p-beta only')
assert.equal(body.parts[2].actions?.[0]?.href, '/dashboard?tab=payments&plan=adm-p-alpha')
assert.equal(body.parts[2].actions?.[0]?.programId, 'p-alpha', 'must preserve 093566dd plan programId binding')
assert.equal(reads.admin.length, 0)
assert.equal(reads.supervisor.length, 0)
console.log('M1_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M1_OK')
  })

  test('M2. Two-program STUDENT: unavailable finance sibling NEVER corrupts valid public catalog or confirmation-gated plan action', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
failFinanceReader = true
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم فاتورتي في هندسة الحاسوب؟ وافتحلي صفحة فواتير برنامج تصميم الأزياء'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم فاتورتي في هندسة الحاسوب؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتحلي صفحة فواتير برنامج تصميم الأزياء', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_payments', programmeRef: 'named' } },
]
const body = await ask(q, { programId: 'p-alpha' })
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'unavailable', 'confirmation_required'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا'))
assert.doesNotMatch(body.parts[1].answer, /420|190/)
assert.equal(body.parts[2].actions?.[0]?.href, '/dashboard?tab=payments&plan=adm-p-alpha')
assert.equal(body.parts[2].actions?.[0]?.programId, 'p-alpha')
console.log('M2_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M2_OK')
  })

  test('M3. Two-program STUDENT: comma-separated unresolved condition yields condition-specific clarification (zero /verify) while preserving public + private answers', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم فاتورتي في هندسة الحاسوب؟ وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم فاتورتي في هندسة الحاسوب؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
]
const body = await ask(q, { programId: 'p-alpha' })
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'answer', 'clarify'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا'))
assert.ok(body.parts[1].answer.includes('420.00 USD'))
assert.match(body.parts[2].answer, /شرط/, 'clarification must be specific to the unresolved condition: ' + body.parts[2].answer)
assert.deepEqual(body.parts[2].actions ?? [], [])
assert.doesNotMatch(JSON.stringify(body), /\/verify/)
console.log('M3_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M3_OK')
  })

  test('M4. Two-program STUDENT (no UI programId): named program answers, ambiguous sibling clarifies specifically without guessing, negated sibling excluded', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
const q = 'كم فاتورتي في هندسة الحاسوب؟ وكم فاتورتي الحالية؟ ولا تفتحلي الامتحانات'
nextDecisions = [
  { index: 1, text: 'كم فاتورتي في هندسة الحاسوب؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'selected' } },
  { index: 1, text: 'تفتحلي الامتحانات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'selected' } },
]
const body = await ask(q)
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'clarify'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('420.00 USD'))
assert.ok(reads.finance.length >= 1 && reads.finance.every(r => r.programId === 'p-beta'), 'ambiguous sibling must never guess p-alpha')
assert.match(body.parts[1].answer, /البرنامج/, 'clarification must ask to specify the programme')
assert.doesNotMatch(JSON.stringify(body), /\/exams/)
console.log('M4_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M4_OK')
  })

  test('M5. Two-program STUDENT: 093566dd duration-scope guard blocks personal remaining-days on catalog while preserving named p-beta plan action', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
const q = 'كم يوم باقيلي في تسجيلي؟ وافتحلي صفحة فواتير برنامج هندسة الحاسوب'
nextDecisions = [
  { index: 1, text: 'كم يوم باقيلي في تسجيلي؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'افتحلي صفحة فواتير برنامج هندسة الحاسوب', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_payments', programmeRef: 'named' } },
]
const body = await ask(q, { programId: 'p-alpha' })
assert.deepEqual(body.parts.map(p => p.outcome), ['clarify', 'confirmation_required'], JSON.stringify(body))
assert.equal(reads.catalog.length, 0, 'personal countdown must never read public catalog duration')
assert.equal(body.parts[1].actions?.[0]?.href, '/dashboard?tab=payments&plan=adm-p-beta')
assert.equal(body.parts[1].actions?.[0]?.programId, 'p-beta')
console.log('M5_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M5_OK')
  })

  test('M6. Two-program STUDENT: mid-turn session revocation BEFORE delivery invalidates private read & private action while preserving public catalog', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
// Auth check sequence on 3-part turn:
// 1: initial route auth, 2: finance op, 3: action op, 4: beforeComposition, 5: beforeDelivery -> revoke on #5!
revokeOnAuthCheck = 5
nextAuthUser = null
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم فاتورتي في هندسة الحاسوب؟ وافتحلي صفحة فواتير برنامج تصميم الأزياء'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم فاتورتي في هندسة الحاسوب؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
  { index: 1, text: 'افتحلي صفحة فواتير برنامج تصميم الأزياء', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_payments', programmeRef: 'named' } },
]
const body = await ask(q, { programId: 'p-alpha' })
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'denied', 'denied'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا'), 'public catalog survives mid-turn private revocation')
assert.equal(body.parts[1].reason, 'scope_changed')
assert.equal(body.parts[2].reason, 'scope_changed')
assert.doesNotMatch(body.answer, /420\.00|adm-p-alpha/)
assert.deepEqual(body.parts[1].actions ?? [], [])
assert.deepEqual(body.parts[2].actions ?? [], [])
console.log('M6_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M6_OK')
  })

  test('M7. SUPERVISOR: 4-part compound (public catalog + scoped supervisor count + exact /supervisor?section=review + forbidden admin action)', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
activeUser = { id: 'sup-1', role: 'SUPERVISOR', status: 'ACTIVE', email: 'sup@example.invalid', emailVerifiedAt: new Date() }
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم عدد طلابي الحاليين؟ وافتح مراجعة الدرجات والالتماسات، وافتح إدارة المقر'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم عدد طلابي الحاليين؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'supervisor.students', field: 'currentStudents', counterScope: ['student', 'current', null] },
  { index: 1, text: 'افتح مراجعة الدرجات والالتماسات', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'review' } },
  { index: 1, text: 'افتح إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'now' } },
]
const body = await ask(q, { desk: 'advisor' })
assert.deepEqual(body.parts.map(p => p.outcome), ['answer', 'answer', 'confirmation_required', 'denied'], JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا'))
assert.ok(body.parts[1].answer.includes('14'))
assert.equal(body.parts[2].actions?.[0]?.href, '/supervisor?section=review')
assert.deepEqual(body.parts[3].actions ?? [], [])
assert.doesNotMatch(JSON.stringify(body), /\/admin/)
assert.equal(reads.admin.length, 0)
console.log('M7_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M7_OK')
  })

  test('M8. SUPERVISOR: mid-turn roster reassignment right BEFORE delivery invalidates supervisor count while preserving independent public catalog', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
activeUser = { id: 'sup-1', role: 'SUPERVISOR', status: 'ACTIVE', email: 'sup@example.invalid', emailVerifiedAt: new Date() }
// Allow check #1 (beforeComposition), then fail on check #2 (beforeDelivery)!
rosterValidUntilCheck = 1
const q = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم عدد الواجبات المعلقة ضمن إشرافي؟'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم عدد الواجبات المعلقة ضمن إشرافي؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'supervisor.students', field: 'pendingAssignments', counterScope: ['assignment', 'pending', null] },
]
const body = await ask(q, { desk: 'advisor' })
assert.equal(body.parts[0].outcome, 'answer', JSON.stringify(body))
assert.ok(body.parts[0].answer.includes('11 شهرًا'))
assert.notEqual(body.parts[1].outcome, 'answer', 'reassigned supervisor count must be invalidated before delivery')
assert.doesNotMatch(body.parts[1].answer, /\b5\b/, 'stale supervisor count must never leak after roster change')
console.log('M8_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M8_OK')
  })

  test('M9. ADMIN: public + counter + exact section + forbidden apply, wrong-section specific clarification, and mid-turn revocation before delivery', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
activeUser = { id: 'adm-1', role: 'ADMIN', status: 'ACTIVE', email: 'adm@example.invalid', emailVerifiedAt: new Date() }

// 9A: 4-part compound (public + admin count + exact section study + forbidden apply_program)
const qA = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم طلب التحاق معلق؟ وافتح قاعة المذاكرة في إدارة المقر، وافتح نموذج الالتحاق'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم طلب التحاق معلق؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'pendingAdmissions', counterScope: ['admission_application', 'pending', null] },
  { index: 1, text: 'افتح قاعة المذاكرة في إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'study' } },
  { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
]
const rA = await ask(qA, { desk: 'administration' })
assert.deepEqual(rA.parts.map(p => p.outcome), ['answer', 'answer', 'confirmation_required', 'denied'], JSON.stringify(rA))
assert.ok(rA.parts[1].answer.includes('12'))
assert.equal(rA.parts[2].actions?.[0]?.href, '/admin?tab=campus&section=study')
assert.deepEqual(rA.parts[3].actions ?? [], [])

// 9B: Wrong section on "افتح قاعة المذاكرة" -> section-specific clarification while valid admin counter answers
const qB = 'كم دفعة قيد التجميع؟ وافتح قاعة المذاكرة في إدارة المقر'
nextDecisions = [
  { index: 1, text: 'كم دفعة قيد التجميع؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'collectingCohorts', counterScope: ['cohort', 'collecting', null] },
  { index: 1, text: 'افتح قاعة المذاكرة في إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'prices' } },
]
const rB = await ask(qB, { desk: 'administration' })
assert.deepEqual(rB.parts.map(p => p.outcome), ['answer', 'clarify'], JSON.stringify(rB))
assert.ok(rB.parts[0].answer.includes('4'))
assert.match(rB.parts[1].answer, /القسم/, 'section mismatch clarification must specifically reference the section: ' + rB.parts[1].answer)
assert.doesNotMatch(JSON.stringify(rB), /section=prices/)

// 9C: Mid-turn admin revocation BEFORE delivery -> public survives, admin count & admin action denied with scope_changed
revokeOnAuthCheck = 5
nextAuthUser = { id: 'stu-9', role: 'STUDENT', status: 'ACTIVE', email: 'other@example.invalid', emailVerifiedAt: new Date() }
const qC = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وكم طلب التحاق معلق؟ وافتح قاعة المذاكرة في إدارة المقر'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'كم طلب التحاق معلق؟', polarity: 'positive', owner: 'self', scope: 'account', service: 'admin.transactions', field: 'pendingAdmissions', counterScope: ['admission_application', 'pending', null] },
  { index: 1, text: 'افتح قاعة المذاكرة في إدارة المقر', polarity: 'positive', owner: 'self', scope: 'account', action: { kind: 'open_admin_campus', section: 'study' } },
]
const rC = await ask(qC, { desk: 'administration' })
assert.deepEqual(rC.parts.map(p => p.outcome), ['answer', 'denied', 'denied'], JSON.stringify(rC))
assert.ok(rC.parts[0].answer.includes('11 شهرًا'))
assert.equal(rC.parts[1].reason, 'scope_changed')
assert.equal(rC.parts[2].reason, 'scope_changed')
assert.doesNotMatch(rC.parts[1].answer, /\b12\b/)
assert.doesNotMatch(JSON.stringify(rC), /\/admin/)
console.log('M9_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M9_OK')
  })

  test('M10. VISITOR / GUEST: public catalog + confirmation action + forbidden private sibling + conditional clarify, plus mid-turn GUEST→ADMIN role switch before delivery', () => {
    const res = runIsolatedPostScenario(
      SHARED_HARNESS +
        String.raw`
// 10A: VISITOR 4-part compound
activeUser = { id: 'vis-1', role: 'VISITOR', status: 'ACTIVE', email: 'vis@example.invalid', emailVerifiedAt: new Date() }
const qA = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وافتح نموذج الالتحاق، وكم فاتورتي الحالية؟ وإذا كان عندي أكثر من تسجيل، افتح صفحة التحقق من الشهادة'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
  { index: 1, text: 'كم فاتورتي الحالية؟', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
  { index: 1, text: 'افتح صفحة التحقق من الشهادة', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } },
]
const rA = await ask(qA)
assert.deepEqual(rA.parts.map(p => p.outcome), ['answer', 'confirmation_required', 'denied', 'clarify'], JSON.stringify(rA))
assert.ok(rA.parts[0].answer.includes('11 شهرًا'))
assert.equal(rA.parts[1].actions?.[0]?.href, '/apply')
assert.equal(reads.finance.length, 0, 'visitor must never read private finance')
assert.match(rA.parts[3].answer, /شرط/, 'conditional clarification must mention condition')
assert.doesNotMatch(JSON.stringify(rA), /\/verify/)

// 10B: GUEST mid-turn role switch to ADMIN right BEFORE delivery -> public catalog survives, apply_program denied with scope_changed
activeUser = null
revokeOnAuthCheck = 4
nextAuthUser = { id: 'adm-9', role: 'ADMIN', status: 'ACTIVE', email: 'adm@example.invalid', emailVerifiedAt: new Date() }
const qB = 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟ وافتح نموذج الالتحاق'
nextDecisions = [
  { index: 1, text: 'كم مدة الدراسة المعلنة لبرنامج إدارة سلاسل الإمداد؟', polarity: 'positive', owner: 'public', scope: 'public', service: 'programs.catalog', parameters: { aspect: 'duration', searchTitles: [PUB_TITLE] } },
  { index: 1, text: 'افتح نموذج الالتحاق', polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program' } },
]
const rB = await ask(qB)
assert.deepEqual(rB.parts.map(p => p.outcome), ['answer', 'denied'], JSON.stringify(rB))
assert.ok(rB.parts[0].answer.includes('11 شهرًا'))
assert.equal(rB.parts[1].reason, 'scope_changed')
assert.deepEqual(rB.parts[1].actions ?? [], [])
console.log('M10_OK')
`,
    )
    expect(res.ok, res.log).toBe(true)
    expect(res.log).toContain('M10_OK')
  })
})
