import { expect, test } from 'bun:test'

test('personal finance focuses the selected ledger without confusing plan balance and invoice', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const programs = [
      { id: 'p1', title: 'برنامج متشابه', state: 'active', studyMode: 'HUMAN_LECTURER' },
      { id: 'p2', title: 'برنامج متشابه', state: 'active', studyMode: 'AI_SELF_STUDY' },
    ]
    const cards = programs.map((p, i) => ({
      programId: p.id, desk: 'finance-scholarships', title: p.title,
      label: 'خطة الرسوم والتقسيط', href: '/dashboard?tab=payments',
      detail: 'المسدّد أو المعفى 610 من 1200 دولار · المتبقي '+(i === 0 ? '590' : '465')+' دولار',
    }))
    const context = { role: 'STUDENT', name: 'Synthetic', programs, cards }
    let paymentReads = 0, installmentReads = 0, planReads = 0, namedRole = 'STUDENT', noisyPlanner = false
    mock.module('next/server', () => ({ NextRequest: Request, NextResponse: Response }))
    mock.module('@/lib/campus-context', () => ({ readCampusContext: async () => { planReads++; return context } }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ ai: true, voice: false, faq: [] }), countCampus: async () => {},
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/supervisor-records', () => ({ supervisorRecords: async (_request, query, previous) => {
      const { answerCampusQuestion } = await import('./src/lib/campus-talk')
      const c = { ...context, role: namedRole }
      return { context: c, reply: answerCampusQuestion(query, c, previous) }
    } }))
    mock.module('@/lib/campus-finance-facts', () => ({ readCampusFinanceFacts: async programId => {
      paymentReads++
      return { status: 'ok', scope: 'program', truncated: false, invoices: programId === 'p1' ? [{
        invoiceNo: 'QA-P1', purpose: 'TUITION', programId, paymentStatus: 'UNPAID',
        proofStatus: null, amountCents: 12300, currency: 'USD', refundStatus: null,
      }] : [] }
    } }))
    mock.module('@/lib/campus-installment-facts', () => ({ readCampusInstallmentFacts: async () => {
      installmentReads++; return { status: 'ok', scope: 'program', truncated: false, requests: [] }
    } }))
    mock.module('@/lib/campus-catalog-facts', () => ({ readCampusCatalogFacts: async () => {
      throw Error('personal focused query should not buy a public catalogue read')
    } }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'اختبار',
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async options => {
      if (options.system.includes('مخطط دلالي')) return noisyPlanner ? JSON.stringify({tools:[{name:'programs.catalog'}],excluded:[]}) : 'unexpected planner text'
      const tokens = [...options.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m => m[0])
      return 'حسب السجل: '+tokens.join('؛ ')+'.'
    } }))
    const { POST } = await import('./src/app/api/campus/talk/route')
    async function ask(question, programId = 'p1', history = []) {
      const r = await POST(new Request('https://campus.invalid/api/campus/talk', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ desk: 'finance-scholarships', question, programId, history }),
      }))
      assert.equal(r.status, 200, question)
      return r.json()
    }
    const all = [
      ['plan1', await ask('كم باقي من خطة الرسوم؟'), /590/, /123|اسم البرنامج|قيود التقسيط/],
      ['plan2', await ask('كم باقي علي من الرسوم؟', 'p2'), /465/, /590|123|اسم البرنامج/],
      ['invoice-only', await ask('كم مبلغ الفاتورة فقط؟'), /123\\.00/, /590|التقسيط/],
      ['invoice-without-details', await ask('كم قيمة الفاتورة بدون تفاصيل ثانية؟'), /123\\.00/, /590|التقسيط/],
      ['missing-invoice', await ask('كم قيمة الفاتورة فقط؟', 'p2'), /لا تظهر.*فواتير/, /465|590|123|التقسيط/],
      ['due-today', await ask('قديش لازم أدفع اليوم بالضبط؟'), /موعد استحقاق.*(?:غير|لا)/, /590|123|465/],
      ['due-date', await ask('متى موعد استحقاق الفاتورة؟'), /موعد استحقاق.*(?:غير|لا)/, /590|123|465/],
      ['payment-status', await ask('دفعت الرسوم ولا لسا؟'), /غير مدفوعة/, /590|اسم البرنامج/],
      ['new-thread', await ask('طيب قديش؟', 'p2'), /تقصد|أي مبلغ/, /590|123|465|ما طابقت/],
      ['compound', await ask('كم مبلغ الفاتورة وكم باقي من خطة الرسوم؟'), /123\\.00[\\s\\S]*590|590[\\s\\S]*123\\.00/, /اسم البرنامج/],
    ]
    noisyPlanner = true
    all.push(
      ['punctuated-invoice', await ask('كم قيمة الفاتورة، بدون تفاصيل ثانية؟'), /123/, /590|التقسيط|تعذّرت قراءة/],
      ['paused-invoice', await ask('كم قيمة الفاتورة؟ بدون تفاصيل ثانية'), /123/, /590|التقسيط|تعذّرت قراءة/],
      ['comma-due', await ask('قديش لازم أدفع اليوم، بالضبط؟'), /موعد استحقاق.*(?:غير|لا)/, /590|123|465/],
      ['invoice-id', await ask('شو رقم فاتورتي؟'), /QA-P1/, /590|التقسيط|تعذّرت قراءة|القبول/],
      ['invoice-exists', await ask('هل صدرت فاتورة؟', 'p2'), /لا تظهر.*فواتير/, /465|التقسيط|القبول/],
      ['no-invoice-plan', await ask('في رسوم علي حتى لو ما صدرت فاتورة؟', 'p2'), /465/, /123|التقسيط|لا تظهر.*فواتير/],
      ['no-invoice-paid-plan', await ask('دفعت الرسوم ولا لسا؟', 'p2'), /المسدّد أو المعفى 610/, /465|123|التقسيط|القبول/],
      ['installment-only', await ask('كم باقي من الأقساط؟'), /لا يظهر.*تقسيط/, /590|123|القبول/],
      ['invoice-follow-up', await ask('طيب قديش؟', 'p1', ['ما حالة فواتيري؟']), /123/, /590|التقسيط|القبول/],
      ['compound-focused', await ask('كم قيمة الفاتورة، وكم باقي من خطة الرسوم؟'), /123[\\s\\S]*590|590[\\s\\S]*123/, /التقسيط|القبول/],
    )
    const bad = all.flatMap(([key, result, yes, no]) => !yes.test(result.answer) || no.test(result.answer) ? [{key, answer: result.answer}] : [])
    assert.deepEqual(bad, [])
    assert.ok(paymentReads)
    assert.ok(planReads)
    assert.ok(installmentReads, 'installment inquiry reads the official installment source')
    // Independent report matrix: the same ten intents under each
    // study context, two programme IDs with an identical title.
    for (const namedCase of ['human','self','graduate']) {
      for (const program of programs) {
        program.studyMode = namedCase === 'human' ? 'HUMAN_LECTURER' : 'AI_SELF_STUDY'
        program.state = namedCase === 'graduate' ? 'graduated' : 'active'
      }
      for (const [programId, bill, balance] of [['p1',true,'590'],['p2',false,'465']]) {
        const checks = [
          ['قديش لازم أدفع اليوم بالضبط؟', /موعد استحقاق.*(?:غير|لا)/, /590|465|123/],
          ['كم باقي من خطة الرسوم؟',new RegExp(balance),/123|طلب تقسيط/],
          ['كم باقي علي من الرسوم؟',new RegExp(balance),/123|طلب تقسيط/],
          ['كم باقي من الأقساط؟',/لا يظهر.*تقسيط/,/123|590|465|هويتك|برامجك|برنامج متشابه/],
          ['متى موعد استحقاق الفاتورة؟',/موعد استحقاق.*(?:غير|لا)/,/590|465|123/],
          ['شو رقم فاتورتي؟',bill ? /QA-P1/ : /لا تظهر.*فواتير/,/590|465|طلب تقسيط/],
          ['هل صدرت فاتورة؟',bill ? /QA-P1/ : /لا تظهر.*فواتير/,/590|465|طلب تقسيط/],
          ['في رسوم علي حتى لو ما صدرت فاتورة؟',new RegExp(balance),/123|طلب تقسيط/],
          ['دفعت الرسوم ولا لسا؟',bill ? /غير مدفوعة/ : /المسدّد أو المعفى 610/,/590|465|طلب تقسيط/],
          ['كم قيمة الفاتورة بدون تفاصيل ثانية؟',bill ? /123/ : /لا تظهر.*فواتير/,/590|465|طلب تقسيط/],
        ]
        for (const [question,yes,no] of checks) {
          for (const noise of [false,true]) {
            noisyPlanner=noise
            const {answer}=await ask(question,programId)
            const label=namedCase+' '+programId+' '+question
            assert.match(answer,yes,label)
            assert.doesNotMatch(answer,no,label)
            assert.doesNotMatch(answer,/تعذّرت قراءة|توجّه إلى مكتب مسؤولة القبول/,label)
          }
        }
      }
    }
    const before = paymentReads
    namedRole = 'SUPERVISOR'
    const staff = await ask('ما حالة فاتورتي الشخصية؟')
    assert.match(staff.answer, /لا أقدر.*فاتورتك الشخصية|فاتورة شخصية.*غير متاحة/)
    assert.doesNotMatch(staff.answer, /123|590/)
    assert.equal(paymentReads, before)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
