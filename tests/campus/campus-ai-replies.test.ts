import { expect, test } from 'bun:test'

test('buildCampusPublicKnowledge excludes closed, QA, generic, all book and unit rows, prices, and payment details', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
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
    mock.module('@prisma/client',()=>({Prisma:{JsonNull:null,DbNull:null},PrismaClient:class{}}))
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse: Response, NextRequest: Request }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ voice: false, ai: true, faq: [], instructions: '' }),
      countCampus: async () => null,
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/campus-access', () => ({ voicePermission: async () => null, automaticVoice: async () => false,
      accessUser: async () => actor(), libraryAllowedForUser: async () => true }))
    mock.module('@/lib/db', () => ({ db: {} }))

    let currentContext = { name: null, role: 'GUEST', programs: [], cards: [] }
    const actor = () => currentContext.role==='GUEST' ? null
      : { id:'owner', role:currentContext.role==='UNVERIFIED'||currentContext.role==='DISABLED'?'STUDENT':currentContext.role,
          status:currentContext.role==='DISABLED'?'DISABLED':'ACTIVE', email:'owner@example.invalid',
          emailVerifiedAt:currentContext.role==='UNVERIFIED'?null:new Date() }
    mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => actor(), getCurrentUser: async () => actor() }))
    let supervisorReads = 0
    mock.module('@/lib/supervisor-records', () => ({ supervisorRecords: async () => { supervisorReads++; throw Error('supervisorRecords must not run in AI mode') } }))
    mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async (user,services) => {
      assert.ok(services.length>0)
      return { context:currentContext, binding:{ actorId:user?.id??null, role:currentContext.role, publicProgramIds:currentContext.cards.filter(c=>c.programId).map(c=>c.programId),
        enrolled:currentContext.programs.filter(x=>x.id).map(x=>({programId:x.id,enrollmentId:'e-'+x.id})),
        admissions:currentContext.programs.filter(x=>x.id).map(x=>({programId:x.id,admissionId:'a-'+x.id})) }, minimalBinding:true }
    } }))
    mock.module('@/lib/campus-context', () => ({
      readCampusContext: async () => currentContext,
      readCampusExamFacts: async () => ({ status:'ok', facts:[{ examId:'ex1', unitId:'u1', programId:'p-act', kind:'UNIT',
        semester:1, title:'امتحان وحدة', attempts:{remaining:2,maximum:3,completed:1}, status:'AVAILABLE', gradeReviewPending:false }] }),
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
    let financeReadStatus = 'ok', financeCalls = 0
    let installmentReadStatus = 'ok'
    mock.module('@/lib/campus-finance-facts', () => ({
      readCampusFinanceFacts: async () => { financeCalls++; return financeReadStatus==='ok'
        ? { status:'ok', scope:'program', truncated:false, invoices:[{ invoiceNo:'INV-1', programId:'p-act', purpose:'TUITION',
            paymentStatus:'UNPAID', proofStatus:null, amountCents:98700, currency:'USD', refundStatus:null }] }
        : { status: financeReadStatus } },
    }))
    mock.module('@/lib/campus-installment-facts', () => ({
      readCampusInstallmentFacts: async () => installmentReadStatus==='ok'
        ? { status:'ok', scope:'program', truncated:false, requests:[] }
        : { status: installmentReadStatus },
    }))
    let lessonCalls = 0
    mock.module('@/lib/campus-lesson', () => ({
      findCampusLesson: async () => { lessonCalls++; return { title: 'التعلم النشط', answer: 'وحدة منشورة: التعلم النشط' } },
    }))
    mock.module('@/lib/campus-library-facts', () => {
      const readCampusLibraryFacts = async () => ({ status: 'ok', mode: 'explain', libraryEntitled: true,
        truncated: false, items: [{ kind: 'unit', title: 'التعلم النشط', programTitle: 'برنامج نشط',
          semester: 1, readable: true, downloadable: false, excerpts: ['مقتطف مصرح'] }] })
      return { hasActiveCampusExamLock: async () => false, readCampusLibraryFacts,
        verifyCampusLibraryRead: async snapshot => JSON.stringify((await readCampusLibraryFacts()).items)===snapshot ? 'ok' : 'unavailable' }
    })
    let calls = 0, understanding = 0
    let llmReply = 'يمكنك مقارنة النمطين من حيث التوقيت والتوجيه المباشر قبل اختيار البرنامج.'
    mock.module('@/lib/text-ai', () => ({
      textAiComplete: async input => {
        assert.equal(input.confirmedFreeOnly, undefined)
        assert.equal(input.storedFreeRankingOnly, undefined)
        // Privacy covers record values sent to the provider, not the
        // asker's own full question (AI-first verbatim) and not numeric
        // transport metadata: nonce/deadline can contain «987» by chance.
        assert.ok(!/987|PRIVATE_NAME/.test(JSON.stringify({ system: input.system, history: input.history }).replace(/nonce[^,}]+/g,'nonce').replace(/\\[\\[\\/?C[A-Za-z0-9]+:\\d+\\]\\]/g,'')))
        if(input.system.includes('عقل فهم واحد')){
          understanding++
          const parsed=JSON.parse(input.history[0].text),q=parsed.question
          const service=q.includes('البرامج المتاحة')?'programs.catalog'
            :q.includes('المنحة والإعفاء')?'scholarships.offers'
            :q.includes('فاتورتي')||q==='كم علي؟'?'finance.invoices'
            :q.includes('التعلم النشط')?'library.explain'
            :q.includes('محاولاتي')?'exams.attempts'
            :'admissions.application_help'
          const owner=['programs.catalog','scholarships.offers','admissions.application_help'].includes(service)?'public':'self'
          return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:q,polarity:'positive',owner,service,confidence:0.95}]})
        }
        calls++
        const frames=[...input.history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
        if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),
          text:llmReply+' '+[...f[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' ')}))})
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
    currentContext = { name: 'زائر', role: 'VISITOR', programs: [], grantStatus:'verified', cards: [{ desk:'finance-scholarships', programId:'p1', title:'منحة عامة', detail:'إعفاء جزئي منشور', label:'مراجعة المنحة', href:'/apply?program=p1' }] }
    assert.equal((await ask('finance-scholarships', 'ما الفرق بين المنحة والإعفاء؟')).source, 'ai')

    // 3. UNVERIFIED public allowed, personal blocked (verify-email)
    currentContext = { name: 'غير مؤكد', role: 'UNVERIFIED', programs: [], cards: [] }
    const publicCatalogue = await ask('admissions-officer', 'ما البرامج المتاحة؟')
    assert.equal(publicCatalogue.source, 'ai')
    assert.match(publicCatalogue.answer, /دبلوم تجريبي منشور/)
    assert.equal(catalogueCalls,1)
    const unverifiedFinance = await ask('finance-scholarships', 'كم فاتورتي؟')
    // AI-first allowlist: unverified cannot select the personal
    // finance service, so it clarifies before any finance reader.
    assert.equal(unverifiedFinance.outcome, 'unavailable'); assert.equal(financeCalls, 0) // forbidden positive tool is invalid model output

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
    // Programme-bound finance carries no account-level payments door.
    assert.ok(![...personal.actions,...(personal.parts??[]).flatMap(x=>x.actions??[])].some(action => action.href.includes('tab=payments')))
    financeReadStatus = 'not_accessible'
    for (const installment of ['unavailable', 'not_accessible']) {
      installmentReadStatus = installment
      const denied = await ask('finance-scholarships', 'كم علي؟', 'p-act')
      assert.doesNotMatch(denied.answer, /987/)
      assert.ok(![...denied.actions,...(denied.parts??[]).flatMap(x=>x.actions??[])].some(action => action.href.includes('tab=payments')))
      assert.match(denied.answer, /غير متاحة من جلستك الحالية|البرنامج المختار/)
    }
    financeReadStatus = installmentReadStatus = 'ok'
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
    assert.equal((await ask('admissions-officer', 'ما الفرق بين أنماط الدراسة؟')).source, 'records');assert.equal(supervisorReads,0);assert.ok(understanding>=10)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
