import { describe, expect, test } from 'bun:test'
import { CAMPUS_STAFF_DATA_MAP } from '@/lib/campus-staff-data-map'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import { resolveCampusOfficialAction } from '@/lib/campus-dialogue-actions'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

type AccountState = {
  id: string
  role: string
  context: CampusContext
  binding: CampusReadBinding
}

const PUB_PROG = { id: 'p-pub', title: 'دبلوم الإدارة العامة' }
const PROG_A = { id: 'p-a', title: 'إدارة المشاريع والقيادة' }
const PROG_B = { id: 'p-b', title: 'التدريب والقيادة' }

const accountStates: AccountState[] = [
  {
    id: 'guest',
    role: 'GUEST',
    context: {
      role: 'GUEST',
      name: null,
      programs: [],
      cards: [{ desk: 'admissions-officer', title: PUB_PROG.title, programId: PUB_PROG.id, detail: '', href: '/apply?program=p-pub', label: 'فتح طلب الالتحاق' }],
    },
    binding: { actorId: null, role: 'GUEST', enrolled: [], admissions: [], publicProgramIds: [PUB_PROG.id] },
  },
  {
    id: 'visitor',
    role: 'VISITOR',
    context: {
      role: 'VISITOR',
      name: 'زائر تجريبي',
      programs: [],
      cards: [{ desk: 'admissions-officer', title: PUB_PROG.title, programId: PUB_PROG.id, detail: '', href: '/apply?program=p-pub', label: 'فتح طلب الالتحاق' }],
    },
    binding: { actorId: 'vis-1', role: 'VISITOR', enrolled: [], admissions: [], publicProgramIds: [PUB_PROG.id] },
  },
  {
    id: 'applicant-only',
    role: 'STUDENT',
    context: {
      role: 'STUDENT',
      name: 'متقدم تجريبي',
      programs: [{ id: PROG_A.id, title: PROG_A.title, state: 'pending', applicantOnly: true, supervisor: null }],
      cards: [],
    },
    binding: { actorId: 'app-1', role: 'STUDENT', enrolled: [], admissions: [{ programId: PROG_A.id, admissionId: 'adm-app' }], publicProgramIds: [] },
  },
  {
    id: 'waiting-human',
    role: 'STUDENT',
    context: {
      role: 'STUDENT',
      name: 'طالب منتظر',
      programs: [{ id: PROG_A.id, title: PROG_A.title, state: 'waiting', studyMode: 'HUMAN_LECTURER', applicantOnly: true, supervisor: null }],
      cards: [],
    },
    binding: { actorId: 'wait-1', role: 'STUDENT', enrolled: [], admissions: [{ programId: PROG_A.id, admissionId: 'adm-wait' }], publicProgramIds: [] },
  },
  {
    id: 'active-ai',
    role: 'STUDENT',
    context: {
      role: 'STUDENT',
      name: 'طالب ذكاء نشط',
      programs: [{ id: PROG_A.id, title: PROG_A.title, state: 'active', study: true, studyMode: 'AI_SELF_STUDY', supervisor: null }],
      cards: [],
    },
    binding: { actorId: 'ai-1', role: 'STUDENT', enrolled: [{ programId: PROG_A.id, enrollmentId: 'enr-ai' }], admissions: [{ programId: PROG_A.id, admissionId: 'adm-ai' }], publicProgramIds: [] },
  },
  {
    id: 'multi-programme',
    role: 'STUDENT',
    context: {
      role: 'STUDENT',
      name: 'طالب متعدد البرامج',
      programs: [
        { id: PROG_A.id, title: PROG_A.title, state: 'active', study: true, supervisor: null },
        { id: PROG_B.id, title: PROG_B.title, state: 'waiting', study: false, supervisor: null },
      ],
      cards: [],
    },
    binding: {
      actorId: 'multi-1',
      role: 'STUDENT',
      enrolled: [
        { programId: PROG_A.id, enrollmentId: 'enr-m1' },
        { programId: PROG_B.id, enrollmentId: 'enr-m2' },
      ],
      admissions: [
        { programId: PROG_A.id, admissionId: 'adm-m1' },
        { programId: PROG_B.id, admissionId: 'adm-m2' },
      ],
      publicProgramIds: [],
    },
  },
  {
    id: 'graduate',
    role: 'STUDENT',
    context: {
      role: 'STUDENT',
      name: 'خريج تجريبي',
      programs: [{ id: PROG_A.id, title: PROG_A.title, state: 'GRADUATED', supervisor: null }],
      cards: [],
    },
    binding: {
      actorId: 'grad-1',
      role: 'STUDENT',
      enrolled: [{ programId: PROG_A.id, enrollmentId: 'enr-grad' }],
      admissions: [{ programId: PROG_A.id, admissionId: 'adm-grad' }],
      certificates: [{ programId: PROG_A.id, certificateId: 'cert-grad' }],
      publicProgramIds: [],
    },
  },
  {
    id: 'supervisor',
    role: 'SUPERVISOR',
    context: { role: 'SUPERVISOR', name: 'مشرف تجريبي', programs: [], cards: [], supervisorDirectorAccess: false },
    binding: { actorId: 'sup-1', role: 'SUPERVISOR', enrolled: [], admissions: [], publicProgramIds: [], supervisorPrograms: [PROG_A] },
  },
  {
    id: 'admin',
    role: 'ADMIN',
    context: { role: 'ADMIN', name: 'إدارة تجريبية', programs: [], cards: [] },
    binding: { actorId: 'adm-user', role: 'ADMIN', enrolled: [], admissions: [], publicProgramIds: [] },
  },
  {
    id: 'disabled',
    role: 'DISABLED',
    context: { role: 'DISABLED', name: 'حساب موقوف', programs: [], cards: [] },
    binding: { actorId: 'dis-1', role: 'DISABLED', enrolled: [], admissions: [], publicProgramIds: [] },
  },
  {
    id: 'unverified',
    role: 'UNVERIFIED',
    context: { role: 'UNVERIFIED', name: 'حساب غير موثق', programs: [], cards: [] },
    binding: { actorId: 'unv-1', role: 'UNVERIFIED', enrolled: [], admissions: [], publicProgramIds: [] },
  },
]

describe('all 12 campus stations × 11 account states dialogue matrix', () => {
  test('every station accepts unprogrammed dialect questions and exposes only role-authorized services', async () => {
    expect(CAMPUS_STAFF_DATA_MAP.length).toBe(12)
    for (const entry of CAMPUS_STAFF_DATA_MAP) {
      for (const state of accountStates) {
        const question = 'بدي أفهم وضعي بوضوح بدون لف ودوران'
        const isPublic = ['GUEST', 'VISITOR', 'UNVERIFIED', 'DISABLED'].includes(state.role)
        const response = {
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: question,
              polarity: 'positive',
              owner: isPublic ? 'public' : 'self',
              service: 'account.context',
              scope: isPublic ? 'public' : 'account',
              parameters: { focus: 'identity' },
              confidence: 0.9,
            },
          ],
        }
        const understanding = await selectCampusSharedUnderstanding(
          [{ index: 1, operationText: question, desk: entry.desk }],
          state.role,
          async opts => {
            expect(opts.system).toContain(entry.roleAr)
            // Never leak private user name or account ids into understanding prompt
            if (state.context.name) expect(opts.system + opts.history[0].text).not.toContain(state.context.name)
            if (state.binding.actorId) expect(opts.system + opts.history[0].text).not.toContain(state.binding.actorId)
            opts.validate?.(JSON.stringify(response))
            return JSON.stringify(response)
          },
          undefined,
          undefined,
          { question },
        )
        expect(understanding.selections.get(1), `${entry.desk} × ${state.id}`).toBe('account.context')
        const speakingDesk = (entry.desk === 'library' || entry.desk === 'director-office' ? 'reception' : entry.desk) as Parameters<typeof planCampusDialogueTools>[0]['desk']
        const plan = planCampusDialogueTools(
          { desk: speakingDesk, question },
          state.context,
          state.binding,
          Date.now() + 5000,
          undefined,
          understanding,
        )
        if (!plan || plan.overflow) throw new Error(`missing plan for ${entry.desk} × ${state.id}`)
        const scope = plan.registry.verified(plan.clauses[0].operations[0].scope)
        expect(scope?.kind).toBe(isPublic ? 'public' : 'account')
        expect(scope?.actorId).toBe(state.binding.actorId)
        plan.registry.dispose()
      }
    }
  })

  test('role escalation attempts fail closed across every unauthorized account state', async () => {
    const unauthorized: [string, string, 'account' | 'programme' | 'public', Record<string, unknown>][] = [
      ['GUEST', 'admin.transactions', 'account', { field: 'submittedApplicationsToday' }],
      ['VISITOR', 'finance.invoices', 'account', { parameters: { field: 'current_invoice' } }],
      ['STUDENT', 'admin.transactions', 'account', { field: 'openPrograms' }],
      ['STUDENT', 'supervisor.students', 'account', { field: 'pendingAssignments' }],
      ['SUPERVISOR', 'admin.transactions', 'account', { field: 'submittedApplicationsToday' }],
      ['SUPERVISOR', 'reviews.status', 'account', { parameters: { family: 'reopen', purpose: 'list', target: 'family', semester: 'any' } }],
      ['ADMIN', 'reviews.status', 'account', { parameters: { family: 'reopen', purpose: 'list', target: 'family', semester: 'any' } }],
      ['DISABLED', 'finance.invoices', 'account', { parameters: { field: 'current_invoice' } }],
      ['UNVERIFIED', 'admissions.status', 'account', { parameters: { field: 'overview' } }],
      ['GUEST', 'library.search', 'public', { parameters: { kind: 'all', programmeFilter: 'none' } }],
    ]
    for (const [role, service, scope, extra] of unauthorized) {
      const q = 'اعطيني هاي المعلومات هسا'
      const turn = await selectCampusSharedUnderstanding(
        [{ index: 1, operationText: q, desk: 'reception' }],
        role,
        async () =>
          JSON.stringify({
            mode: 'tools',
            decisions: [{ index: 1, text: q, polarity: 'positive', owner: scope === 'public' ? 'public' : 'self', service, scope, ...extra }],
          }),
      )
      expect(turn.selections.size, `${role} must not select ${service}`).toBe(0)
    }
  })

  test('recentQuestions multi-turn continuity is passed safely and suppressed when referenceContextAmbiguous is true', async () => {
    const q = 'طب واللي بعده؟'
    let seenPayload: Record<string, unknown> = {}
    await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: q, desk: 'finance-scholarships' }],
      'STUDENT',
      async opts => {
        seenPayload = JSON.parse(opts.history[0].text)
        return JSON.stringify({ mode: 'clarification', reply: 'أي برنامج أو فاتورة تقصد تحديدًا؟' })
      },
      undefined,
      undefined,
      {
        question: q,
        previous: 'شو فاتورتي في إدارة المشاريع؟',
        recentQuestions: ['أول سؤال', 'ثاني سؤال', 'ثالث سؤال', 'رابع سؤال', 'خامس سؤال'],
        neutralDialogue: [{ question: 'مرحبا', answer: 'أهلاً بك' }],
        referenceContextAmbiguous: false,
      },
    )
    expect(seenPayload.recentQuestions).toEqual(['ثاني سؤال', 'ثالث سؤال', 'رابع سؤال', 'خامس سؤال'])

    await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: q, desk: 'finance-scholarships' }],
      'STUDENT',
      async opts => {
        seenPayload = JSON.parse(opts.history[0].text)
        return JSON.stringify({ mode: 'clarification', reply: 'ممكن توضح أي سجل تقصد؟' })
      },
      undefined,
      undefined,
      {
        question: q,
        previous: 'شو فاتورتي في إدارة المشاريع؟',
        recentQuestions: ['سؤال سابق'],
        referenceContextAmbiguous: true,
      },
    )
    expect(seenPayload.recentQuestions).toBeUndefined()
  })

  test('provider timeout/error fails closed with zero selections and zero invented reply', async () => {
    for (const err of [new Error('504 Gateway Timeout'), new Error('provider network error')]) {
      const turn = await selectCampusSharedUnderstanding(
        [{ index: 1, operationText: 'شو علي اليوم؟', desk: 'reception' }],
        'STUDENT',
        async () => {
          throw err
        },
      )
      expect(turn.selections.size).toBe(0)
      expect(turn.reply).toBeUndefined()
      expect(turn.clauseDecisions).toEqual([])
    }
  })

  test('multi-programme student without programme name clarifies instead of guessing one programme, while active student action never mutates', async () => {
    const multi = accountStates.find(s => s.id === 'multi-programme')!
    const q = 'اعطيني خطة تدريبي هسا'
    const turn = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: q, desk: 'academic-supervisor' }],
      'STUDENT',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            { index: 1, text: q, polarity: 'positive', owner: 'self', service: 'training.plan', scope: 'programme', parameters: { section: 'all', programmeRef: 'only' } },
          ],
        }),
    )
    const plan = planCampusDialogueTools({ desk: 'academic-supervisor', question: q }, multi.context, multi.binding, Date.now() + 5000, undefined, turn)
    if (!plan || plan.overflow) throw new Error('expected clarify plan')
    expect(plan.immediate.get(1)).toBe('clarify')
    expect(plan.clauses[0].operations).toEqual([])
    plan.registry.dispose()

    const active = accountStates.find(s => s.id === 'active-ai')!
    const actionRes = resolveCampusOfficialAction(
      { kind: 'open_exams', scope: 'programme', programmeRef: 'only' },
      { kind: 'programme', role: 'STUDENT', actorId: 'ai-1', programId: PROG_A.id, enrollmentIds: ['enr-ai'], enrollmentPairs: [{ enrollmentId: 'enr-ai', programId: PROG_A.id }], admissionIds: ['adm-ai'] },
      active.context,
    )
    expect(actionRes.status).toBe('confirmation_required')
  })

  test('compound dialect request across desks keeps exact order and distinct outcomes with zero PII leak', () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

const user = { id: 'multi-1', role: 'STUDENT', status: 'ACTIVE', email: 'secret@example.test', emailVerifiedAt: new Date() }
const context = {
  role: 'STUDENT', name: 'الاسم السري الكامل', cards: [],
  programs: [
    { id: 'p-a', title: 'إدارة المشاريع والقيادة', state: 'active', study: true, supervisor: null },
    { id: 'p-b', title: 'التدريب والقيادة', state: 'waiting', study: false, supervisor: null },
  ],
}
const binding = {
  actorId: 'multi-1', role: 'STUDENT', publicProgramIds: [],
  enrolled: [{ programId: 'p-a', enrollmentId: 'enr-a' }, { programId: 'p-b', enrollmentId: 'enr-b' }],
  admissions: [{ programId: 'p-a', admissionId: 'adm-a' }, { programId: 'p-b', admissionId: 'adm-b' }],
}

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => user, getCurrentUser: async () => user }))
mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async () => ({ context, binding, minimalBinding: true }) }))
mock.module('@/lib/campus-finance-facts', () => ({
  readCampusFinanceFacts: async () => ({ status: 'ok', scope: 'program', truncated: false, invoices: [] }),
}))
mock.module('@/lib/campus-admission-facts', () => {
  const readCampusAdmissionFacts = async () => ({
    status: 'ok', scope: 'program', truncated: false,
    applications: [{ programId: 'p-b', programTitle: 'التدريب والقيادة', status: 'WAITLIST', studyMode: 'HUMAN_LECTURER', documents: { state: 'NOT_APPLICABLE' } }],
  })
  return { readCampusAdmissionFacts,
    verifyCampusAdmissionFacts: async snapshot => JSON.stringify((await readCampusAdmissionFacts()).applications)===snapshot ? 'ok' : 'unavailable' }
})
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    const rawPrompt = JSON.stringify(opts)
    assert.ok(!rawPrompt.includes('secret@example.test'), 'email must never leak to LLM')
    assert.ok(!rawPrompt.includes('الاسم السري الكامل'), 'private name must never leak to LLM')
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [
          { index: 1, text: 'شو فواتيري في برنامج إدارة المشاريع والقيادة', polarity: 'positive', owner: 'self', scope: 'programme', service: 'finance.invoices', parameters: { field: 'current_invoice', programmeRef: 'named' } },
          { index: 1, text: 'شو نمط دراسة طلبي في برنامج التدريب والقيادة', polarity: 'positive', owner: 'self', scope: 'programme', service: 'admissions.status', parameters: { field: 'study_mode', programmeRef: 'named' } },
          { index: 1, text: 'افتحلي امتحانات إدارة المشاريع والقيادة', polarity: 'positive', owner: 'self', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'named' } },
        ],
      })
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({ nonce: frames[0][2], parts: frames.map(f => ({ index: Number(f[3]), text: 'بحسب سجل القبول: ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' ') })) })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')
const question = 'شو فواتيري في برنامج إدارة المشاريع والقيادة، وشو نمط دراسة طلبي في برنامج التدريب والقيادة، وافتحلي امتحانات إدارة المشاريع والقيادة'
const res = await (await POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'reception', question }) }))).json()
assert.deepEqual(res.parts.map(p => [p.index, p.outcome]), [[1, 'empty'], [2, 'answer'], [3, 'confirmation_required']], JSON.stringify(res))
assert.ok(res.parts[1].answer.includes('الدراسة بمحاضر بشري'))
assert.ok(res.parts[1].answer.includes('لا يثبت بدء الدراسة'))
assert.deepEqual(res.parts[2].actions, [{ href: '/dashboard/program/p-a?section=exams', label: 'فتح امتحانات البرنامج داخل المقر' }])
console.log('MATRIX_COMPOUND_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('MATRIX_COMPOUND_OK')
  })
})
