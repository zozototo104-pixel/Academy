import { describe, expect, test } from 'bun:test'
import {
  CAMPUS_OFFICIAL_ACTION_KINDS,
  allowedCampusActions,
  campusActionSupportedScopes,
  isAllowedCampusServiceHref,
  parseCampusActionRequest,
  resolveCampusOfficialAction,
  type CampusOfficialActionKind,
} from '@/lib/campus-dialogue-actions'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusBoundScope } from '@/lib/campus-read-binding'

const activeStudentCtx: CampusContext = {
  role: 'STUDENT',
  name: 'QA STUDENT',
  programs: [{ id: 'p-act', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null }],
  cards: [{ desk: 'admissions-officer', title: 'إدارة المشاريع', programId: 'p-act', detail: '', href: '/apply?program=p-act', label: 'فتح طلب الالتحاق' }],
}

const waitingStudentCtx: CampusContext = {
  role: 'STUDENT',
  name: 'QA WAITING',
  programs: [{ id: 'p-wait', title: 'القيادة', state: 'waiting', study: false, supervisor: null }],
  cards: [],
}

const scopeFor = (role: string, kind: 'public' | 'account' | 'programme', overrides?: Partial<CampusBoundScope>): CampusBoundScope => ({
  kind,
  role,
  actorId: role === 'GUEST' ? null : 'actor-1',
  programId: kind === 'programme' ? 'p-act' : undefined,
  enrollmentIds: kind === 'programme' ? ['enr-1'] : [],
  enrollmentPairs: kind === 'programme' ? [{ enrollmentId: 'enr-1', programId: 'p-act' }] : [],
  admissionIds: kind === 'programme' ? ['adm-1'] : [],
  ...overrides,
})

describe('official campus actions — all 25 kinds, allowlist, confirmation_required, zero direct mutation', () => {
  test('every one of the 25 official action kinds resolves to an allowlisted official route with confirmation_required', () => {
    expect(CAMPUS_OFFICIAL_ACTION_KINDS).toHaveLength(25)
    const sampleRole: Record<CampusOfficialActionKind, { role: string; scope: 'public' | 'account' | 'programme'; ctx: CampusContext; overrides?: Partial<CampusBoundScope> }> = {
      apply_program: { role: 'GUEST', scope: 'public', ctx: activeStudentCtx, overrides: { programId: 'p-act' } },
      track_application: { role: 'STUDENT', scope: 'public', ctx: activeStudentCtx },
      open_support_contact: { role: 'GUEST', scope: 'public', ctx: activeStudentCtx },
      open_login: { role: 'GUEST', scope: 'public', ctx: activeStudentCtx },
      open_password_recovery: { role: 'GUEST', scope: 'public', ctx: activeStudentCtx },
      open_certificate_verify: { role: 'GUEST', scope: 'public', ctx: activeStudentCtx },
      open_payments: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_exams: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_appeals: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_reopen_exam_appeal: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_reopen_assignment_appeal: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_extension_request: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_assignments: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_units: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_lectures: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_supervision: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_thesis: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_cohorts: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_certificates: { role: 'STUDENT', scope: 'account', ctx: activeStudentCtx },
      open_researcher: { role: 'STUDENT', scope: 'account', ctx: activeStudentCtx },
      open_transcript: { role: 'STUDENT', scope: 'programme', ctx: activeStudentCtx },
      open_director: { role: 'STUDENT', scope: 'account', ctx: activeStudentCtx },
      open_supervisor_desk: { role: 'SUPERVISOR', scope: 'account', ctx: { role: 'SUPERVISOR', name: 'SUP', programs: [], cards: [] } },
      open_admin_campus: { role: 'ADMIN', scope: 'account', ctx: { role: 'ADMIN', name: 'ADM', programs: [], cards: [] } },
      open_admin_admissions: { role: 'ADMIN', scope: 'account', ctx: { role: 'ADMIN', name: 'ADM', programs: [], cards: [] } },
    }

    for (const kind of CAMPUS_OFFICIAL_ACTION_KINDS) {
      const cfg = sampleRole[kind]
      const raw: Record<string, unknown> = { kind }
      if (cfg.scope === 'programme') raw.programmeRef = 'only'
      const parsed = parseCampusActionRequest(cfg.role, cfg.scope, raw)
      expect(parsed, kind).toBeDefined()
      const resolved = resolveCampusOfficialAction(parsed!, scopeFor(cfg.role, cfg.scope, cfg.overrides), cfg.ctx)
      expect(resolved.status, kind).toBe('confirmation_required')
      if (resolved.status === 'confirmation_required') {
        expect(isAllowedCampusServiceHref(resolved.action.href), resolved.action.href).toBe(true)
        expect(resolved.message).toContain('لن يُنفَّذ')
        expect(resolved.message).toContain('تأكيدك الصريح')
      }
    }
  })

  test('enforces strict role, ownership, state and ambiguity checks', () => {
    // Non-active waiting student cannot open exams or appeals/reopen/extension
    for (const kind of ['open_exams', 'open_appeals', 'open_reopen_exam_appeal', 'open_reopen_assignment_appeal', 'open_extension_request'] as const) {
      const action = parseCampusActionRequest('STUDENT', 'programme', { kind, programmeRef: 'only' })!
      expect(resolveCampusOfficialAction(action, scopeFor('STUDENT', 'programme', { programId: 'p-wait' }), waitingStudentCtx).status, kind).toBe('denied')
    }

    // EXPIRED allows grade appeals and extension requests, denies active-only reopen actions
    const expiredCtx: CampusContext = { role: 'STUDENT', name: 'EXP', programs: [{ id: 'p-exp', title: 'منتهٍ', state: 'EXPIRED', study: false, supervisor: null }], cards: [] }
    expect(resolveCampusOfficialAction(parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_appeals', programmeRef: 'only' })!, scopeFor('STUDENT', 'programme', { programId: 'p-exp' }), expiredCtx).status).toBe('confirmation_required')
    expect(resolveCampusOfficialAction(parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_extension_request', programmeRef: 'only' })!, scopeFor('STUDENT', 'programme', { programId: 'p-exp' }), expiredCtx).status).toBe('confirmation_required')
    expect(resolveCampusOfficialAction(parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_reopen_exam_appeal', programmeRef: 'only' })!, scopeFor('STUDENT', 'programme', { programId: 'p-exp' }), expiredCtx).status).toBe('denied')

    // GRADUATED allows grade appeals, denies extension requests
    const gradCtx: CampusContext = { role: 'STUDENT', name: 'GRAD', programs: [{ id: 'p-grad', title: 'خريج', state: 'GRADUATED', study: false, supervisor: null }], cards: [] }
    expect(resolveCampusOfficialAction(parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_appeals', programmeRef: 'only' })!, scopeFor('STUDENT', 'programme', { programId: 'p-grad' }), gradCtx).status).toBe('confirmation_required')
    expect(resolveCampusOfficialAction(parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_extension_request', programmeRef: 'only' })!, scopeFor('STUDENT', 'programme', { programId: 'p-grad' }), gradCtx).status).toBe('denied')

    // Multiple admissions on same programme -> open_payments clarifies instead of guessing plan=
    const openPayments = parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_payments', programmeRef: 'only' })!
    expect(resolveCampusOfficialAction(openPayments, scopeFor('STUDENT', 'programme', { admissionIds: ['adm-1', 'adm-2'] }), activeStudentCtx).status).toBe('clarify')

    // Multi-programme student without linked admission does not fall back to generic payments
    const multiCtx: CampusContext = {
      role: 'STUDENT', name: 'MULTI', cards: [],
      programs: [
        { id: 'p-act', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null },
        { id: 'p-two', title: 'القيادة', state: 'active', study: true, supervisor: null },
      ],
    }
    expect(resolveCampusOfficialAction(openPayments, scopeFor('STUDENT', 'programme', { admissionIds: [] }), multiCtx).status).toBe('clarify')

    // Programme-scoped open_transcript pins both programId and enrollmentId
    const openTranscript = parseCampusActionRequest('STUDENT', 'programme', { kind: 'open_transcript', programmeRef: 'only' })!
    const tr = resolveCampusOfficialAction(openTranscript, scopeFor('STUDENT', 'programme'), activeStudentCtx)
    expect(tr.status).toBe('confirmation_required')
    if (tr.status === 'confirmation_required') {
      expect(tr.action.href).toBe('/dashboard?tab=transcript&programId=p-act&enrollmentId=enr-1')
    }

    // Role boundaries
    expect(campusActionSupportedScopes('open_admin_campus', 'STUDENT')).toEqual([])
    expect(campusActionSupportedScopes('open_admin_campus', 'SUPERVISOR')).toEqual([])
    expect(campusActionSupportedScopes('open_supervisor_desk', 'STUDENT')).toEqual([])
    expect(campusActionSupportedScopes('open_supervisor_desk', 'ADMIN')).toEqual([])
    expect(parseCampusActionRequest('ADMIN', 'public', { kind: 'apply_program' })).toBeUndefined()
    expect(resolveCampusOfficialAction({ kind: 'apply_program', scope: 'public' }, scopeFor('ADMIN', 'public'), { role: 'ADMIN', name: 'A', programs: [], cards: [] }).status).toBe('denied')

    // Supervisor without director access cannot open director office
    const openDirector = parseCampusActionRequest('SUPERVISOR', 'account', { kind: 'open_director' })!
    expect(resolveCampusOfficialAction(openDirector, scopeFor('SUPERVISOR', 'account'), { role: 'SUPERVISOR', name: 'S', programs: [], cards: [], supervisorDirectorAccess: false }).status).toBe('denied')
    expect(resolveCampusOfficialAction(openDirector, scopeFor('SUPERVISOR', 'account'), { role: 'SUPERVISOR', name: 'S', programs: [], cards: [], supervisorDirectorAccess: true }).status).toBe('confirmation_required')

    // Allowlist rejects arbitrary URLs or mutation endpoints
    for (const badHref of ['https://evil.test', '/api/reopen-appeals', '/dashboard?tab=payments&delete=1', '/admin?tab=users', 'javascript:alert(1)']) {
      expect(isAllowedCampusServiceHref(badHref), badHref).toBe(false)
    }
  })

  test('action and service are mutually exclusive in shared understanding', async () => {
    const q = 'افتحلي صفحة الالتماسات'
    const both = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: q, desk: 'exams-appeals' }],
      'STUDENT',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: q,
              polarity: 'positive',
              owner: 'self',
              scope: 'programme',
              service: 'reviews.status',
              action: { kind: 'open_appeals', programmeRef: 'only' },
            },
          ],
        }),
    )
    expect(both.clauseDecisions).toEqual([])
    expect(both.selections.size).toBe(0)
  })

  test('talk route returns confirmation_required for action clause and keeps read+action compound clauses independent with zero DB writes', () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let dbWrites = 0
const user = { id: 'student-1', role: 'STUDENT', status: 'ACTIVE', email: 's@example.test', emailVerifiedAt: new Date() }
const context = { role: 'STUDENT', name: 'QA', cards: [], programs: [{ id: 'p-a', title: 'إدارة المشاريع', state: 'active', study: true, supervisor: null }] }
const binding = { actorId: 'student-1', role: 'STUDENT', publicProgramIds: [], enrolled: [{ programId: 'p-a', enrollmentId: 'enr-a' }], admissions: [{ programId: 'p-a', admissionId: 'adm-a' }] }

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => user, getCurrentUser: async () => user }))
mock.module('@/lib/db', () => ({ db: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => { dbWrites++; throw Error('unexpected DB write') } }) }) }))
mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async () => ({ context, binding, minimalBinding: true }) }))
mock.module('@/lib/campus-finance-facts', () => ({
  readCampusFinanceFacts: async () => ({
    status: 'ok', scope: 'program', truncated: false,
    invoices: [{ invoiceNo: 'INV-1', purpose: 'TUITION', paymentStatus: 'UNPAID', proofStatus: null, amountCents: 20000, currency: 'USD', refundStatus: null }],
  }),
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      const input = JSON.parse(opts.history[0].text)
      if (input.question.includes('و')) {
        return JSON.stringify({
          mode: 'tools',
          decisions: [
            { index: 1, text: 'كم فاتورتي', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'only' } },
            { index: 1, text: 'افتحلي الاعتراضات', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } },
          ],
        })
      }
      return JSON.stringify({
        mode: 'tools',
        decisions: [{ index: 1, text: input.question, polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_appeals', programmeRef: 'only' } }],
      })
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({ nonce: frames[0][2], parts: frames.map(f => ({ index: Number(f[3]), text: 'الفاتورة: ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' ') })) })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')

const single = await (await POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'exams-appeals', question: 'افتحلي صفحة الاعتراضات' }) }))).json()
assert.equal(single.outcome, 'confirmation_required', JSON.stringify(single))
assert.deepEqual(single.parts[0].actions, [{ href: '/dashboard/program/p-a?section=appeals', label: 'فتح اعتراضات الدرجات داخل المقر' }])
assert.ok(single.answer.includes('لن يُنفَّذ'))
assert.equal(dbWrites, 0)

const mixed = await (await POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'finance-scholarships', question: 'كم فاتورتي، وافتحلي الاعتراضات' }) }))).json()
assert.deepEqual(mixed.parts.map(p => p.outcome), ['answer', 'confirmation_required'], JSON.stringify(mixed))
assert.ok(mixed.parts[0].answer.includes('200.00 USD'))
assert.deepEqual(mixed.parts[1].actions, [{ href: '/dashboard/program/p-a?section=appeals', label: 'فتح اعتراضات الدرجات داخل المقر' }])
assert.equal(dbWrites, 0)
console.log('ACTIONS_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('ACTIONS_OK')
  })
})

test('admissions review is a fixed admin account destination with no model arguments', () => {
  const kind = 'open_admin_admissions'
  const ctx: CampusContext = { role: 'ADMIN', name: 'ADM', programs: [], cards: [] }
  expect(isAllowedCampusServiceHref('/admin?tab=admissions')).toBe(true)
  expect(allowedCampusActions('ADMIN')).toContainEqual({ kind, scopes: ['account'] })
  const request = parseCampusActionRequest('ADMIN', 'account', { kind })!
  expect(request).toBeDefined()
  const resolve = (bound: CampusBoundScope) => resolveCampusOfficialAction(request, bound, ctx)
  expect(resolve(scopeFor('ADMIN', 'account'))).toMatchObject({
    status: 'confirmation_required', action: { href: '/admin?tab=admissions' },
  })
  expect(resolve(scopeFor('ADMIN', 'account', { actorId: null })).status).toBe('denied')
  for (const role of ['GUEST', 'VISITOR', 'UNVERIFIED', 'DISABLED', 'STUDENT', 'SUPERVISOR', 'LECTURER']) {
    expect(allowedCampusActions(role).some(item => item.kind === kind)).toBe(false)
    expect(parseCampusActionRequest(role, 'account', { kind })).toBeUndefined()
    expect(resolve(scopeFor(role, 'account')).status).toBe('denied')
  }
  for (const scope of ['public', 'programme'] as const) {
    expect(parseCampusActionRequest('ADMIN', scope, { kind })).toBeUndefined()
    expect(resolve(scopeFor('ADMIN', scope)).status).toBe('denied')
  }
  for (const extra of [{ token: 'private' }, { href: '/admin?tab=admissions' }, { section: 'requests' }, { programmeRef: 'only' }]) {
    expect(parseCampusActionRequest('ADMIN', 'account', { kind, ...extra })).toBeUndefined()
  }
})
