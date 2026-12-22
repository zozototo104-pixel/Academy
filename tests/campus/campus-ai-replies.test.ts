import { expect, test } from 'bun:test'

test('buildCampusPublicKnowledge excludes closed, QA, generic, all book and unit rows, prices, and payment details', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'

    let capturedWhere = null
    mock.module('@/lib/db', () => ({
      db: {
        program: {
          findMany: async args => {
            capturedWhere = args
            return [
              {
                slug: 'public-mba',
                titleAr: 'الماجستير العام المفتوح',
                titleEn: 'Public MBA',
                category: 'MASTERS',
                hours: 60,
                price: 999,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: {},
                description: 'برنامج إداري عام منشور للجميع.',
                learningPlan: { deferredEnrollmentEnabled: false, progressiveMaterialsEnabled: false },
                books: [{ title: 'كتاب الإدارة المنشور', titleEn: 'Published Book', author: 'مؤلف عام' }],
                units: [{ title: 'وحدة التخطيط المعتمدة', semester: 1 }],
              },
              {
                slug: 'qa-full-journey-demo',
                titleAr: 'برنامج جودة رحلة كاملة QA تجريبي',
                titleEn: 'QA Full Journey Program Demo',
                category: 'DIPLOMA',
                hours: 10,
                price: 123,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: {},
                description: 'QA_SECRET_PROGRAM',
                learningPlan: null,
                books: [{ title: 'كتاب QA مخفي', titleEn: '', author: '' }],
                units: [{ title: 'وحدة QA مخفية', semester: 1 }],
              },
              {
                slug: 'qa-sandbox-1',
                titleAr: 'برنامج اختبار اصطناعي',
                titleEn: 'QA Sandbox',
                category: 'DIPLOMA',
                hours: 10,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: {},
                description: 'QA_SANDBOX_SECRET',
                learningPlan: null,
                books: [],
                units: [],
              },
              {
                slug: 'academic-researcher-track',
                titleAr: 'برنامج الباحث المغلق',
                titleEn: 'Closed Researcher',
                category: 'SERVICE',
                hours: 20,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: { researchIntakeApproved: false },
                description: 'CLOSED_RESEARCHER_SECRET',
                learningPlan: null,
                books: [],
                units: [],
              },
              {
                slug: 'all-specializations-diploma',
                titleAr: 'دبلوم كافة التخصصات',
                titleEn: 'All Specializations',
                category: 'DIPLOMA',
                hours: 40,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: {},
                description: 'GENERIC_TRACK_SECRET',
                learningPlan: null,
                books: [],
                units: [],
              },
              {
                slug: 'restricted-cohort-program',
                titleAr: 'برنامج دفعة مقيّدة',
                titleEn: 'Restricted Cohort',
                category: 'MASTERS',
                hours: 50,
                active: true,
                registrationStatus: 'OPEN',
                admissionRules: {},
                description: 'برنامج مفتوح بوصف عام فقط.',
                learningPlan: { deferredEnrollmentEnabled: true, progressiveMaterialsEnabled: true },
                books: [{ title: 'RESTRICTED_BOOK_SECRET', titleEn: '', author: '' }],
                units: [{ title: 'RESTRICTED_UNIT_SECRET', semester: 1 }],
              },
            ]
          },
        },
        setting: { findMany: async () => [], findUnique: async () => null },
      },
    }))
    mock.module('@/lib/payments', () => ({
      getGatewayConfig: async () => { throw new Error('payment config must not be read') },
      paymentDiagnostics: async () => { throw new Error('payment diagnostics must not be read') },
    }))
    mock.module('@/lib/academic-research', () => ({
      ACADEMIC_RESEARCHER_SLUG: 'academic-researcher-track',
      isAcademicResearchIntakeOpen: p => p.active && p.registrationStatus === 'OPEN' && p.admissionRules?.researchIntakeApproved === true,
    }))
    const { buildCampusPublicKnowledge } = await import('./src/lib/platform-agent')
    const out = await buildCampusPublicKnowledge('الماجستير العام المفتوح')

    assert.equal(capturedWhere.where.active, true)
    assert.equal(capturedWhere.where.registrationStatus, 'OPEN')
    assert.equal(capturedWhere.select.books, undefined)
    assert.equal(capturedWhere.select.units, undefined)
    assert.equal(capturedWhere.select.price, undefined)
    assert.equal(capturedWhere.select._count, undefined)
    assert.ok(out.includes('الماجستير العام المفتوح'))
    assert.ok(out.includes('برنامج إداري عام منشور للجميع.'))
    assert.ok(out.includes('برنامج دفعة مقيّدة'))
    for (const forbidden of [
      'QA_SECRET_PROGRAM', 'QA_SANDBOX_SECRET', 'CLOSED_RESEARCHER_SECRET',
      'GENERIC_TRACK_SECRET', 'RESTRICTED_BOOK_SECRET', 'RESTRICTED_UNIT_SECRET',
      'كتاب الإدارة المنشور', 'وحدة التخطيط المعتمدة', 'Published Book', 'مؤلف عام',
      '999', '123', 'USDT', 'Binance', 'IBAN', 'دولار',
    ]) {
      assert.ok(!out.includes(forbidden), 'unexpected leak: ' + forbidden)
    }
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('/api/campus/talk composes one masked AI answer for every role; PII is cut, unsafe phrasing emergencies', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse: Response, NextRequest: Request }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ voice: false, ai: true, faq: [], instructions: '' }),
      countCampus: async () => null,
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/campus-access', () => ({ voicePermission: async () => null, automaticVoice: async () => false }))
    mock.module('@/lib/db', () => ({ db: {} }))

    let currentContext = { name: null, role: 'GUEST', programs: [], cards: [] }
    mock.module('@/lib/campus-context', () => ({
      readCampusContext: async () => currentContext,
      applicationLabels: {},
    }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => 'PUBLIC_ONLY',
      buildPlatformAgentSystem: (role, data) => role + ' ' + data,
    }))
    let catalogueCalls = 0
    mock.module('@/lib/campus-catalog-facts', () => ({
      readCampusCatalogFacts: async () => { catalogueCalls++; return {status:'ok',truncated:false,
        programs:[{title:'دبلوم تجريبي منشور',category:'DIPLOMA'}]} },
    }))
    // Finance intent now mandates the official invoice/installment
    // readers; a failed read must keep the authorized context card.
    let financeReadStatus = 'unavailable'
    let installmentReadStatus = 'unavailable'
    mock.module('@/lib/campus-finance-facts', () => ({
      readCampusFinanceFacts: async () => ({ status: financeReadStatus }),
    }))
    mock.module('@/lib/campus-installment-facts', () => ({
      readCampusInstallmentFacts: async () => ({ status: installmentReadStatus }),
    }))
    let lessonCalls = 0
    mock.module('@/lib/campus-lesson', () => ({
      findCampusLesson: async () => { lessonCalls++; return { title: 'التعلم النشط', answer: 'وحدة منشورة: التعلم النشط' } },
    }))
    mock.module('@/lib/campus-library-facts', () => ({
      readCampusLibraryFacts: async () => ({ status: 'ok', mode: 'explain', libraryEntitled: true,
        truncated: false, items: [{ kind: 'unit', title: 'التعلم النشط', programTitle: 'برنامج نشط',
          semester: 1, readable: true, downloadable: false, excerpts: ['مقتطف مصرح'] }] }),
    }))
    let calls = 0
    let llmReply = 'يمكنك مقارنة النمطين من حيث التوقيت والتوجيه المباشر قبل اختيار البرنامج.'
    mock.module('@/lib/text-ai', () => ({
      textAiComplete: async input => {
        calls++
        if(input.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
        assert.equal(input.confirmedFreeOnly, undefined)
        assert.equal(input.storedFreeRankingOnly, undefined)
        // Privacy covers the prose sent to the provider (system+history),
        // not numeric call metadata: deadlineMs can contain «987» by
        // chance and must not masquerade as a leaked private value.
        assert.ok(!/987|PRIVATE_NAME|رقم هويتي/.test(JSON.stringify({ system: input.system, history: input.history })))
        const tokens=[...input.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
        return llmReply+(tokens.length?' '+tokens.join(' '):'')
      },
    }))

    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = async (desk, question, programId) => {
      const res = await POST(new Request('https://campus.invalid/api/campus/talk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ desk, question, programId }),
      }))
      return res.json()
    }

    // 1. GUEST public
    currentContext = { name: null, role: 'GUEST', programs: [], cards: [] }
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'ai')

    // 2. VISITOR (signed-in visitor) public
    currentContext = { name: 'زائر', role: 'VISITOR', programs: [], cards: [] }
    assert.equal((await ask('finance-scholarships', 'ما الفرق بين المنحة والإعفاء؟')).source, 'ai')

    // 3. UNVERIFIED public allowed, personal blocked (verify-email)
    currentContext = { name: 'غير مؤكد', role: 'UNVERIFIED', programs: [], cards: [] }
    const publicCatalogue = await ask('admissions-officer', 'ما البرامج المتاحة؟')
    assert.equal(publicCatalogue.source, 'ai')
    assert.match(publicCatalogue.answer, /دبلوم تجريبي منشور/)
    assert.equal(catalogueCalls,1)
    assert.equal((await ask('finance-scholarships', 'كم فاتورتي؟')).source, 'ai')

    // 4. STUDENT with applicantOnly waiting program can still ask conceptual public questions & lesson
    currentContext = {
      name: 'PRIVATE_NAME',
      role: 'STUDENT',
      programs: [
        { id: 'p-wait', title: 'برنامج منتظر', studyMode: 'HUMAN_LECTURER', state: 'waiting', applicantOnly: true, supervisor: null },
        { id: 'p-act', title: 'برنامج نشط', studyMode: 'AI_SELF_STUDY', state: 'active', study: true, supervisor: null },
      ],
      cards: [{ desk: 'finance-scholarships', programId: 'p-act', title: 'فاتورة', detail: '987 USD', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments' }],
    }
    assert.equal((await ask('admissions-officer', 'شو الفرق بين الدراسة الذاتية والمحاضر البشري؟')).source, 'ai')
    assert.equal((await ask('lecturer', 'اشرحلي وحدة التعلم النشط', 'p-act')).source, 'ai')
    assert.equal(lessonCalls, 0)

    // 5. Personal, staff and disabled questions compose from masked record facts
    const personal = await ask('finance-scholarships', 'كم علي؟', 'p-act')
    assert.equal(personal.source, 'ai')
    assert.ok(personal.answer.includes('987'))
    assert.ok(personal.actions.some(action => action.href.includes('tab=payments')))
    financeReadStatus = 'not_accessible'
    for (const installment of ['unavailable', 'not_accessible']) {
      installmentReadStatus = installment
      const denied = await ask('finance-scholarships', 'كم علي؟', 'p-act')
      assert.doesNotMatch(denied.answer, /987/)
      assert.ok(!denied.actions.some(action => action.href.includes('tab=payments')))
      assert.match(denied.answer, /غير متاحة من جلستك الحالية|البرنامج المختار/)
    }
    financeReadStatus = installmentReadStatus = 'unavailable'
    assert.equal((await ask('exams-appeals', 'كم محاولاتي؟', 'p-act')).source, 'ai')
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟ رقم هويتي 12345678')).source, 'ai')
    currentContext = { name: 'موقوف', role: 'DISABLED', programs: [], cards: [] }
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'ai')
    currentContext = { name: 'مشرف', role: 'SUPERVISOR', programs: [], staffSummary: 'طلابك 3', cards: [] }
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'ai')
    currentContext = { name: 'مدير', role: 'ADMIN', admin: true, programs: [], staffSummary: 'إدارة', cards: [] }
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'ai')

    // Unsafe LLM output containing digits or URL falls back to records
    currentContext = { name: null, role: 'GUEST', programs: [], cards: [] }
    llmReply = 'الرسوم 500 دولار عبر https://example.invalid'
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'records')
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
