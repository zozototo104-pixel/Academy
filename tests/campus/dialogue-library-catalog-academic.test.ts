import { describe, expect, test } from 'bun:test'
import { parseCampusLibraryParameters } from '@/lib/campus-dialogue-library-parameters'
import { parseCampusCatalogParameters } from '@/lib/campus-dialogue-catalog-parameters'
import { parseCampusAcademicParameters } from '@/lib/campus-dialogue-academic-parameters'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import { studyFactsToTypedFacts, type CampusSemanticPlan, type CampusStudyRead } from '@/lib/campus-agent'
import { trainingPlanToFacts } from '@/lib/campus-academic-activity-facts'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

const studentContext: CampusContext = {
  role: 'STUDENT',
  name: 'QA STUDENT',
  programs: [
    { id: 'p-a', title: 'إدارة المشاريع والقيادة', state: 'active', study: true, supervisor: null },
    { id: 'p-b', title: 'التدريب والقيادة', state: 'active', study: true, supervisor: null },
  ],
  cards: [
    { desk: 'admissions-officer', title: 'دبلوم الإدارة العامة', programId: 'p-pub', detail: '', href: '/apply?program=p-pub', label: 'فتح طلب الالتحاق' },
  ],
}

const studentBinding: CampusReadBinding = {
  actorId: 'student-1',
  role: 'STUDENT',
  enrolled: [
    { programId: 'p-a', enrollmentId: 'enr-a' },
    { programId: 'p-b', enrollmentId: 'enr-b' },
  ],
  admissions: [],
  publicProgramIds: ['p-pub'],
}

describe('library.search and library.explain closed parameters and scope isolation', () => {
  test('sanitizes topic and rejects URLs, CUIDs, template tokens, secrets and control chars', () => {
    expect(parseCampusLibraryParameters('library.search', 'account', { kind: 'book', programmeFilter: 'none' })).toEqual({
      service: 'library.search',
      kind: 'book',
      programmeFilter: 'none',
    })
    expect(parseCampusLibraryParameters('library.explain', 'account', { kind: 'unit', topic: 'منهجية البحث النوعي', programmeFilter: 'selected' })).toEqual({
      service: 'library.explain',
      kind: 'unit',
      topic: 'منهجية البحث النوعي',
      programmeFilter: 'selected',
    })
    // library.explain requires topic
    expect(parseCampusLibraryParameters('library.explain', 'account', { kind: 'all', programmeFilter: 'none' })).toBeUndefined()
    for (const badTopic of [
      'ا',
      'x'.repeat(101),
      'https://example.invalid/book',
      'www.example.invalid',
      'owner@example.invalid',
      '<script>alert(1)</script>',
      '{{secret}}',
      'c' + 'a'.repeat(24),
      'my password here',
      'api token leak',
      'bad\u0000topic',
    ]) {
      expect(parseCampusLibraryParameters('library.explain', 'public', { kind: 'all', topic: badTopic, programmeFilter: 'none' }), badTopic).toBeUndefined()
    }
    expect(parseCampusLibraryParameters('library.search', 'programme', { kind: 'all', programmeFilter: 'none' })).toBeUndefined()
  })

  test('programmeFilter none prevents UI query.programId from leaking into general library search', async () => {
    const question = 'ابحثلي عن كتب عن القيادة بالمكتبة'
    const turn = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question, desk: 'library' }],
      'STUDENT',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: question,
              polarity: 'positive',
              owner: 'self',
              service: 'library.search',
              scope: 'account',
              parameters: { kind: 'book', topic: 'القيادة', programmeFilter: 'none' },
            },
          ],
        }),
      undefined,
      undefined,
      { question, selectedProgrammePresent: true },
    )
    const plan = planCampusDialogueTools({ desk: 'reception', question, programId: 'p-a' }, studentContext, studentBinding, Date.now() + 5000, undefined, turn)
    if (!plan || plan.overflow) throw new Error('expected library plan')
    const op = plan.clauses[0].operations[0]
    const invoke = plan.invocations.get(JSON.stringify(op))
    expect(invoke?.query.programId).toBeUndefined()
    expect(invoke?.libraryParameters?.topic).toBe('القيادة')
    plan.registry.dispose()
  })

  test('programmeFilter named, selected and prior resolve cleanly without granting enrollment', async () => {
    const namedQ = 'ابحث عن كتاب في برنامج التدريب والقيادة'
    const namedTurn = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: namedQ, desk: 'library' }],
      'STUDENT',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            { index: 1, text: namedQ, polarity: 'positive', owner: 'self', service: 'library.search', scope: 'account', parameters: { kind: 'book', programmeFilter: 'named' } },
          ],
        }),
      undefined,
      undefined,
      { question: namedQ, selectedProgrammePresent: true },
    )
    const namedPlan = planCampusDialogueTools({ desk: 'reception', question: namedQ, programId: 'p-a' }, studentContext, studentBinding, Date.now() + 5000, undefined, namedTurn)
    if (!namedPlan || namedPlan.overflow) throw new Error('expected named library plan')
    const op1 = namedPlan.clauses[0].operations[0]
    expect(namedPlan.invocations.get(JSON.stringify(op1))?.query.programId).toBe('p-b')
    namedPlan.registry.dispose()

    const priorQ = 'اشرحلي معنى الحوكمة فيها'
    const priorTurn = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: priorQ, desk: 'library' }],
      'STUDENT',
      async () =>
        JSON.stringify({
          mode: 'tools',
          decisions: [
            { index: 1, text: priorQ, polarity: 'positive', owner: 'self', service: 'library.explain', scope: 'account', parameters: { kind: 'all', topic: 'الحوكمة', programmeFilter: 'prior' } },
          ],
        }),
      undefined,
      undefined,
      { question: priorQ, previous: 'دبلوم الإدارة العامة', selectedProgrammePresent: true },
    )
    const priorPlan = planCampusDialogueTools({ desk: 'reception', question: priorQ, programId: 'p-a' }, studentContext, studentBinding, Date.now() + 5000, 'دبلوم الإدارة العامة', priorTurn)
    if (!priorPlan || priorPlan.overflow) throw new Error('expected prior library plan')
    const op2 = priorPlan.clauses[0].operations[0]
    expect(priorPlan.invocations.get(JSON.stringify(op2))?.query.programId).toBe('p-pub')
    priorPlan.registry.dispose()
  })

  test('active exam lock denies library.search and library.explain at talk route before and after composition', () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let locked = true
let lockAfterRead = false
const user = { id: 'student-1', role: 'STUDENT', status: 'ACTIVE', email: 's@example.test', emailVerifiedAt: new Date() }
const context = { role: 'STUDENT', name: 'QA', cards: [], programs: [{ id: 'p-a', title: 'إدارة المشاريع والقيادة', state: 'active', study: true, supervisor: null }] }
const binding = { actorId: 'student-1', role: 'STUDENT', publicProgramIds: [], enrolled: [{ programId: 'p-a', enrollmentId: 'enr-a' }], admissions: [] }

mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => user, getCurrentUser: async () => user }))
mock.module('@/lib/campus-access', () => ({ accessUser: async () => user, libraryAllowedForUser: async () => true }))
mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async () => ({ context, binding, minimalBinding: true }) }))
mock.module('@/lib/campus-library-facts', () => ({
  hasActiveCampusExamLock: async () => locked,
  readCampusLibraryFacts: async (input) => {
    assert.equal(input.programId, undefined, 'programmeFilter none must not receive UI programId')
    if (locked) return { status: 'exam_locked' }
    const out = { status: 'ok', mode: 'explain', libraryEntitled: true, items: [{ kind: 'book', title: 'كتاب القيادة', programTitle: 'عام', semester: 1, readable: true, downloadable: false, excerpts: ['مقتطف محمي أثناء الامتحان'] }], truncated: false }
    if (lockAfterRead) locked = true
    return out
  },
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [{
          index: 1, text: 'اشرحلي مفهوم الحوكمة', polarity: 'positive', owner: 'self',
          service: 'library.explain', scope: 'account',
          parameters: { kind: 'all', topic: 'الحوكمة', programmeFilter: 'none' },
        }],
      })
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({ nonce: frames[0][2], parts: frames.map(f => ({ index: Number(f[3]), text: [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' ') })) })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')
const ask = () => POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'reception', programId: 'p-a', question: 'اشرحلي مفهوم الحوكمة' }) }))

const lockedRes = await (await ask()).json()
assert.equal(lockedRes.outcome, 'denied', JSON.stringify(lockedRes))
assert.ok(!lockedRes.answer.includes('مقتطف محمي'))

locked = false
lockAfterRead = true
const postReadLock = await (await ask()).json()
assert.equal(postReadLock.outcome, 'denied', JSON.stringify(postReadLock))
assert.ok(!postReadLock.answer.includes('مقتطف محمي'))
console.log('LIBRARY_LOCK_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('LIBRARY_LOCK_OK')
  })
})

describe('programs.catalog parameters and 2-program comparison without false clarify', () => {
  test('validates public-only scope, aspects, categories and searchTitles', () => {
    expect(parseCampusCatalogParameters('public', { aspect: 'comparison', categories: ['DIPLOMA', 'MASTERS'], searchTitles: ['إدارة المشاريع', 'القيادة التربوية'] })).toEqual({
      service: 'programs.catalog',
      aspect: 'comparison',
      categories: ['DIPLOMA', 'MASTERS'],
      searchTitles: ['إدارة المشاريع', 'القيادة التربوية'],
    })
    expect(parseCampusCatalogParameters('account', { aspect: 'overview' })).toBeUndefined()
    expect(parseCampusCatalogParameters('public', { aspect: 'fees', categories: ['DIPLOMA', 'DIPLOMA'] })).toBeUndefined()
    expect(parseCampusCatalogParameters('public', { aspect: 'fees', searchTitles: ['https://evil.test'] })).toBeUndefined()
    expect(parseCampusCatalogParameters('public', { aspect: 'fees', searchTitles: ['a', 'b', 'c', 'd'] })).toBeUndefined()
  })

  test('comparison naming 2 programmes passes catalogParameters without unresolved-reference clarify and toggles admission requirements', () => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        String.raw`
import assert from 'node:assert/strict'
import { mock } from 'bun:test'

let seenCatalogArgs = []
mock.module('next/server', () => ({ NextResponse: Response, NextRequest: class extends Request { get nextUrl() { return new URL(this.url) } }, after: () => {} }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ ai: true, voice: false, faq: [], instructions: '' }), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => null, getCurrentUser: async () => null }))
mock.module('@/lib/campus-minimal-binding', () => ({
  readCampusMinimalBinding: async () => ({
    context: { role: 'GUEST', name: null, programs: [], cards: [
      { desk: 'admissions-officer', title: 'إدارة المشاريع', programId: 'p1', detail: '', href: '/apply?program=p1', label: 'فتح طلب الالتحاق' },
      { desk: 'admissions-officer', title: 'القيادة التربوية', programId: 'p2', detail: '', href: '/apply?program=p2', label: 'فتح طلب الالتحاق' },
    ] },
    binding: { actorId: null, role: 'GUEST', enrolled: [], admissions: [], publicProgramIds: ['p1', 'p2'] },
    minimalBinding: true,
  }),
}))
mock.module('@/lib/campus-catalog-facts', () => ({
  readCampusCatalogFacts: async args => {
    seenCatalogArgs.push(args)
    return { status: 'ok', programs: [{ title: 'إدارة المشاريع', category: 'DIPLOMA', duration: 'سنة', fee: '500 USD' }], requirements: args.includeAdmissionRequirements ? ['هوية سارية'] : undefined, truncated: false }
  },
}))
mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
mock.module('@/lib/text-ai', () => ({
  textAiComplete: async opts => {
    if (opts.system.includes('عقل فهم واحد مشترك')) {
      const input = JSON.parse(opts.history[0].text)
      const aspect = input.question.includes('الرسوم') ? 'fees' : 'comparison'
      return JSON.stringify({
        mode: 'tools',
        decisions: [{
          index: 1, text: input.question, polarity: 'positive', owner: 'public',
          service: 'programs.catalog', scope: 'public',
          parameters: { aspect, searchTitles: ['إدارة المشاريع', 'القيادة التربوية'] },
        }],
      })
    }
    const frames = [...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return JSON.stringify({ nonce: frames[0][2], parts: frames.map(f => ({ index: Number(f[3]), text: 'من الفهرس: ' + [...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m => m[0]).join(' ') })) })
  },
}))

const { POST } = await import('@/app/api/campus/talk/route')
const cmp = await (await POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'admissions-officer', question: 'قارن بين إدارة المشاريع والقيادة التربوية' }) }))).json()
assert.equal(cmp.outcome, 'answer', JSON.stringify(cmp))
assert.equal(seenCatalogArgs[0].includeAdmissionRequirements, true)
assert.deepEqual(seenCatalogArgs[0].focusTitles, ['إدارة المشاريع', 'القيادة التربوية'])

const fees = await (await POST(new Request('http://localhost/api/campus/talk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ desk: 'admissions-officer', question: 'شو الرسوم لإدارة المشاريع والقيادة التربوية؟' }) }))).json()
assert.equal(fees.outcome, 'answer', JSON.stringify(fees))
assert.equal(seenCatalogArgs[1].includeAdmissionRequirements, false)
console.log('CATALOG_OK')
`,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const out = child.stdout.toString() + child.stderr.toString()
    expect(child.exitCode, out).toBe(0)
    expect(out).toContain('CATALOG_OK')
  })
})

describe('academic parameters and fact filtering', () => {
  test('enforces role-aware scopes for academic services and account.context', () => {
    expect(parseCampusAcademicParameters('STUDENT', 'training.plan', 'account', { section: 'all' })).toBeUndefined()
    expect(parseCampusAcademicParameters('STUDENT', 'training.plan', 'programme', { section: 'reading', programmeRef: 'only' })).toEqual({
      service: 'training.plan',
      section: 'reading',
      programmeRef: 'only',
    })
    expect(parseCampusAcademicParameters('STUDENT', 'program.units', 'programme', { semester: 2, status: 'remaining', programmeRef: 'selected' })).toEqual({
      service: 'program.units',
      semester: 2,
      status: 'remaining',
      programmeRef: 'selected',
    })
    expect(parseCampusAcademicParameters('STUDENT', 'program.progress', 'account', {})).toEqual({ service: 'program.progress' })
    expect(parseCampusAcademicParameters('STUDENT', 'academic-record.transcript', 'programme', { focus: 'grade', programmeRef: 'named' })).toEqual({
      service: 'academic-record.transcript',
      focus: 'grade',
      programmeRef: 'named',
    })
    expect(parseCampusAcademicParameters('GUEST', 'account.context', 'public', { focus: 'identity' })).toEqual({
      service: 'account.context',
      focus: 'identity',
    })
    expect(parseCampusAcademicParameters('GUEST', 'account.context', 'account', { focus: 'identity' })).toBeUndefined()
    expect(parseCampusAcademicParameters('ADMIN', 'account.context', 'account', { focus: 'identity' })).toEqual({
      service: 'account.context',
      focus: 'identity',
    })
    expect(parseCampusAcademicParameters('ADMIN', 'account.context', 'programme', { focus: 'programs', programmeRef: 'only' })).toBeUndefined()
    expect(parseCampusAcademicParameters('SUPERVISOR', 'program.units', 'account', { semester: 'any', status: 'all' })).toBeUndefined()
  })

  test('program.units filters by semester and status while preserving official disclaimers', () => {
    const read: CampusStudyRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      programs: [
        {
          programTitle: 'إدارة المشاريع',
          studyState: 'CURRENT',
          progress: { completed: 1, total: 3, percent: 33 },
          visibleUnits: {
            truncated: false,
            rows: [
              { title: 'وحدة 1 فصل 1 مكتملة', semester: 1, complete: true },
              { title: 'وحدة 2 فصل 1 متبقية', semester: 1, complete: false },
              { title: 'وحدة 3 فصل 2 متبقية', semester: 2, complete: false },
            ],
          },
        },
      ],
    }
    const plan: CampusSemanticPlan = { tools: [{ name: 'program.units' }], excluded: [], strictSource: true }
    const filtered = studyFactsToTypedFacts(read, plan, { semester: 1, status: 'remaining' })
    expect(filtered.some(f => f.value.includes('وحدة 2 فصل 1 متبقية'))).toBe(true)
    expect(filtered.some(f => f.value.includes('وحدة 1 فصل 1 مكتملة'))).toBe(false)
    expect(filtered.some(f => f.value.includes('وحدة 3 فصل 2 متبقية'))).toBe(false)

    const emptyFiltered = studyFactsToTypedFacts(read, plan, { semester: 2, status: 'completed' })
    expect(emptyFiltered[0].value).toContain('عدم ظهور وحدة لا يعني عدم وجود منهج')
  })

  test('trainingPlanToFacts filters strictly by requested section', () => {
    const plan = {
      title: 'إدارة المشاريع',
      progress: '2 من 6',
      reading: [{ title: 'قراءة أصول الإدارة', href: '/unit/1' }],
      assignments: ['واجب تخطيط المشروع'],
      exams: ['امتحان الوحدة الأولى'],
      passed: 1,
      unitsHref: '/dashboard/program/p-a?section=units',
      assignmentsHref: '/dashboard/program/p-a?section=assignments',
      examsHref: '/dashboard/program/p-a?section=exams',
    }
    const readingOnly = trainingPlanToFacts(plan, 'empty', 'reading')
    expect(readingOnly.some(f => f.value.includes('قراءة أصول الإدارة'))).toBe(true)
    expect(readingOnly.some(f => f.value.includes('واجب تخطيط المشروع'))).toBe(false)
    expect(readingOnly.some(f => f.value.includes('امتحان الوحدة الأولى'))).toBe(false)

    const examsOnly = trainingPlanToFacts(plan, 'empty', 'exams')
    expect(examsOnly.some(f => f.value.includes('امتحان الوحدة الأولى'))).toBe(true)
    expect(examsOnly.some(f => f.value.includes('قراءة أصول الإدارة'))).toBe(false)
    expect(examsOnly.some(f => f.value.includes('واجب تخطيط المشروع'))).toBe(false)
  })
})
