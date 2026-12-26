import { describe, expect, test } from 'bun:test'
import {
  hasDisguisedClarificationAssertion,
  hasUnsupportedNoReadClaim,
  safeCampusNoReadTurn,
} from '@/lib/campus-dialogue-turn'
import { completeCampusDialogueTurn } from '@/lib/campus-dialogue-no-read-review'
import {
  academicTranscriptToFacts,
} from '@/lib/campus-academic-activity-facts'
import {
  financeFactsToTypedFacts,
  libraryToTypedFacts,
  type CampusFinanceRead,
  type CampusLibraryRead,
} from '@/lib/campus-agent'
import { resolveCampusStudentProgrammeScope } from '@/lib/campus-dialogue-programme-scope'
import { campusScopedDashboardHref, campusDashboardProgramme } from '@/lib/campus-dashboard-scope'
import {
  parseCampusActionRequest,
  resolveCampusOfficialAction,
} from '@/lib/campus-dialogue-actions'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusBoundScope, CampusReadBinding } from '@/lib/campus-read-binding'

describe('Stage 7 Axis 1 — No-read contract for conversation and clarification (AR + EN)', () => {
  test('blocks ungrounded membership, status, action, and disguised clarification assertions in final mode', () => {
    const blockedConversation = [
      'أصبحت من طلاب الأكاديمية رسميًا',
      'صرت من طلابنا الآن',
      'أنت الآن طالب مقيد رسميًا',
      'طلبك مقبول',
      'تم سداد فاتورتك بنجاح',
      'ما عندك أي مستحقات مالية',
      'مبروك قبولك في البرنامج',
      'You are now officially a student at the academy',
      'Your application is approved',
      'Your invoice has been paid',
      'You have no unpaid invoices',
      'Nothing is due on your account',
      'Congratulations on your acceptance',
      'Since your payment is confirmed, everything is ready',
    ]
    const hardBlockedInPass1 = new Set(['تم سداد فاتورتك بنجاح'])
    for (const reply of blockedConversation) {
      expect(hasUnsupportedNoReadClaim(reply), `expected claim blocked: ${reply}`).toBe(true)
      expect(safeCampusNoReadTurn({ mode: 'conversation', reply }, { final: true }), reply).toBeUndefined()
      if (hardBlockedInPass1.has(reply)) {
        expect(safeCampusNoReadTurn({ mode: 'conversation', reply }), `pass-1 hard block: ${reply}`).toBeUndefined()
      } else {
        // Pass 1 still lets subtle prose drafts reach Pass 2 semantic review
        expect(safeCampusNoReadTurn({ mode: 'conversation', reply }), `pass-1: ${reply}`).toBeDefined()
      }
    }

    const blockedClarification = [
      'طلبك مقبول، بتحب أفتح ملفك؟',
      'أصبحت من طلاب الأكاديمية رسميًا، أي برنامج تقصد؟',
      'تم سداد الرسوم. أي فاتورة أخرى تريد؟',
      'Your application is approved, would you like me to open your file?',
      'Your fee is paid. Which programme do you mean?',
      'Since your payment is confirmed, which invoice should I open?',
      'You have no unpaid balance, should I check receipts?',
    ]
    for (const reply of blockedClarification) {
      expect(hasDisguisedClarificationAssertion(reply), `expected disguised clarification blocked: ${reply}`).toBe(true)
      expect(safeCampusNoReadTurn({ mode: 'clarification', reply }, { final: true }), reply).toBeUndefined()
    }
  })

  test('allows genuine social conversation and neutral presupposition-free clarification in AR and EN', () => {
    const allowedConversation = [
      'أهلًا، كيف بقدر أساعدك اليوم؟',
      'أنا مسؤولة القبول والتسجيل في الأكاديمية.',
      'بكل سرور، خبرني شو بتحتاج وأنا معك.',
      'Hello! How can I help you today?',
      'I am the admissions assistant for the academy.',
    ]
    for (const reply of allowedConversation) {
      expect(hasUnsupportedNoReadClaim(reply), reply).toBe(false)
      expect(safeCampusNoReadTurn({ mode: 'conversation', reply }, { final: true }), reply).toEqual({
        mode: 'conversation',
        reply,
      })
    }

    const allowedClarification = [
      'بتقصد طلبك الحالي ولا طلب سابق؟',
      'تمام، أي برنامج تقصد؟',
      'للتأكد، بتقصد رسوم التقديم ولا الرسوم الدراسية؟',
      'Which programme are you asking about?',
      'Sure, do you mean the application fee or tuition?',
      'To clarify, which semester do you need?',
    ]
    for (const reply of allowedClarification) {
      expect(hasDisguisedClarificationAssertion(reply), reply).toBe(false)
      expect(safeCampusNoReadTurn({ mode: 'clarification', reply }, { final: true }), reply).toEqual({
        mode: 'clarification',
        reply,
      })
    }
  })

  test('pass-2 review rejects disguised clarification draft and redirects to tools', async () => {
    const calls: string[] = []
    const result = await completeCampusDialogueTurn(
      async opts => {
        calls.push(opts.system)
        if (calls.length === 1) {
          return JSON.stringify({ mode: 'clarification', reply: 'طلبك مقبول، بتحب أفتح ملفك؟' })
        }
        expect(opts.system).toContain('mode=clarification')
        expect(opts.system).toContain('mode=conversation')
        return JSON.stringify({
          mode: 'tools',
          decisions: [
            {
              index: 1,
              text: 'شو وضع قبولي؟',
              polarity: 'positive',
              owner: 'self',
              service: 'admissions.status',
              scope: 'account',
              parameters: { field: 'status' },
            },
          ],
        })
      },
      {
        system: 'contract',
        history: [{ role: 'user', text: 'شو وضع قبولي؟' }],
        temperature: 0,
        maxOutputTokens: 400,
        json: true,
        purpose: 'CHAT',
        taskLevel: 'GENERAL',
        deadlineMs: Date.now() + 10_000,
      },
      text => {
        const parsed = JSON.parse(text)
        if (parsed.mode !== 'tools' && !safeCampusNoReadTurn(parsed, { final: true })) {
          throw new Error('rejected')
        }
      },
    )
    expect(calls).toHaveLength(2)
    expect(JSON.parse(result).mode).toBe('tools')
  })
})

describe('Stage 7 Axis 2 — Finance completeness & multi-programme follow-up scope lock', () => {
  const plan = { tools: [{ name: 'finance.invoices' as const }], excluded: [], strictSource: true }

  test('includes TUITION_INSTALLMENT under tuition via TUITION_PURPOSES and preserves all accreditation labels + programTitle', () => {
    const read: CampusFinanceRead = {
      status: 'ok',
      scope: 'account',
      truncated: false,
      invoices: [
        {
          invoiceNo: 'INV-INST-1',
          programId: 'raw-prog-id-hidden',
          programTitle: 'إدارة المشاريع والقيادة',
          purpose: 'TUITION_INSTALLMENT',
          paymentStatus: 'UNPAID',
          proofStatus: null,
          amountCents: 15000,
          currency: 'USD',
          refundStatus: null,
        },
        {
          invoiceNo: 'INV-ACC-APP',
          programId: 'raw-acc-1',
          programTitle: 'الاعتماد المهني',
          purpose: 'ACCREDITATION_APP',
          paymentStatus: 'UNPAID',
          proofStatus: null,
          amountCents: 10000,
          currency: 'USD',
          refundStatus: null,
        },
        {
          invoiceNo: 'INV-ACC-FEE',
          programId: 'raw-acc-2',
          programTitle: 'اعتماد المدربين',
          purpose: 'ACCREDITATION_FEE',
          paymentStatus: 'PAID',
          proofStatus: null,
          amountCents: 8000,
          currency: 'USD',
          refundStatus: null,
        },
      ],
    }

    const tuitionFacts = financeFactsToTypedFacts(read, plan, { field: 'current_invoice', purpose: 'tuition' })
    expect(tuitionFacts).toHaveLength(1)
    expect(tuitionFacts[0].value).toContain('قسط رسوم دراسية')
    expect(tuitionFacts[0].value).toContain('إدارة المشاريع والقيادة')
    expect(tuitionFacts[0].value).not.toContain('raw-prog-id-hidden')

    const accOverview = financeFactsToTypedFacts(read, plan, { field: 'invoice_overview', purpose: 'accreditation' })
    expect(accOverview).toHaveLength(2)
    expect(accOverview.some(f => f.value.includes('رسوم طلب الاعتماد') && f.value.includes('الاعتماد المهني'))).toBe(true)
    expect(accOverview.some(f => f.value.includes('رسوم تقديم الاعتماد') && f.value.includes('اعتماد المدربين'))).toBe(true)
    expect(accOverview.every(f => !f.value.includes('raw-acc-'))).toBe(true)
  })

  test('never presents a settled invoice as open under current_invoice, clarifies duplicates, and keeps proof unpaid', () => {
    const settledOnly: CampusFinanceRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      invoices: [
        {
          invoiceNo: 'INV-OLD-PAID',
          programId: 'p1',
          programTitle: 'دبلوم الجودة',
          purpose: 'TUITION',
          paymentStatus: 'PAID',
          proofStatus: null,
          amountCents: 30000,
          currency: 'USD',
          refundStatus: null,
        },
      ],
    }
    const res = financeFactsToTypedFacts(settledOnly, plan, { field: 'current_invoice' })
    expect(res).toHaveLength(1)
    expect(res[0].value).toContain('لا توجد فاتورة مفتوحة حاليًا')
    expect(res[0].value).toContain('ليست فاتورة مفتوحة للسداد')
    expect(res[0].value).toContain('300.00 USD')

    const proofPending: CampusFinanceRead = {
      status: 'ok',
      scope: 'program',
      truncated: false,
      invoices: [
        {
          invoiceNo: 'INV-OPEN-PROOF',
          programId: 'p1',
          programTitle: 'دبلوم الجودة',
          purpose: 'TUITION',
          paymentStatus: 'UNPAID',
          proofStatus: 'ACCEPTED',
          amountCents: 20000,
          currency: 'USD',
          refundStatus: null,
        },
      ],
    }
    const proofRes = financeFactsToTypedFacts(proofPending, plan, { field: 'payment_status' })
    expect(proofRes[0].value).toContain('غير مدفوعة')
    expect(proofRes[0].value).toContain('ليس تسجيل سداد')

    const dupOpen: CampusFinanceRead = {
      status: 'ok',
      scope: 'account',
      truncated: false,
      invoices: [
        { invoiceNo: 'INV-A', programId: 'p1', programTitle: 'برنامج أ', purpose: 'TUITION', paymentStatus: 'UNPAID', proofStatus: null, amountCents: 10000, currency: 'USD', refundStatus: null },
        { invoiceNo: 'INV-B', programId: 'p2', programTitle: 'برنامج ب', purpose: 'TUITION', paymentStatus: 'UNPAID', proofStatus: null, amountCents: 20000, currency: 'USD', refundStatus: null },
      ],
    }
    const dupRes = financeFactsToTypedFacts(dupOpen, plan, { field: 'current_invoice', purpose: 'tuition' })
    expect(dupRes).toHaveLength(1)
    expect(dupRes[0].outcome).toBe('clarify')
    expect(dupRes[0].value).not.toContain('INV-A')
    expect(dupRes[0].value).not.toContain('INV-B')
    expect(dupRes[0].value).not.toContain('300')
  })

  test('bare follow-up after a named programme refuses widening to account scope', () => {
    const binding: CampusReadBinding = {
      actorId: 's1',
      role: 'STUDENT',
      publicProgramIds: [],
      enrolled: [
        { programId: 'p1', enrollmentId: 'e1' },
        { programId: 'p2', enrollmentId: 'e2' },
      ],
      admissions: [],
    }
    const programmes = [
      { id: 'p1', title: 'إدارة المشاريع والقيادة' },
      { id: 'p2', title: 'التدريب والقيادة' },
    ]
    expect(
      resolveCampusStudentProgrammeScope(
        'account',
        undefined,
        binding,
        programmes,
        'طيب قديش؟',
        'كم فاتورتي في برنامج إدارة المشاريع والقيادة؟',
        undefined,
      ),
    ).toEqual({ kind: 'clarify' })
    expect(
      resolveCampusStudentProgrammeScope(
        'account',
        undefined,
        binding,
        programmes,
        'how much?',
        'How much is my invoice in برنامج التدريب والقيادة?',
        undefined,
      ),
    ).toEqual({ kind: 'clarify' })
    // Explicit account-wide request still resolves to account
    expect(
      resolveCampusStudentProgrammeScope(
        'account',
        undefined,
        binding,
        programmes,
        'اعرض كل فواتيري في الحساب كله',
        'كم فاتورتي في برنامج إدارة المشاريع والقيادة؟',
        undefined,
      ),
    ).toEqual({ kind: 'account' })
  })
})

describe('Stage 7 Axis 3 — Transcript focus slicing & library explain grounding', () => {
  test('academicTranscriptToFacts slices status, grade, and summary strictly by focus', () => {
    const data = {
      programs: [
        {
          programId: 'p1',
          enrollmentId: 'e1',
          title: 'دبلوم الإدارة الحديثة',
          status: 'COMPLETED',
          finalScore: 91,
        },
      ],
    }
    const statusFacts = academicTranscriptToFacts(data, 'p1', 'status')
    expect(statusFacts).toHaveLength(1)
    expect(statusFacts[0].value).toContain('مكتمل')
    expect(statusFacts[0].value).not.toContain('91')

    const gradeFacts = academicTranscriptToFacts(data, 'p1', 'grade')
    expect(gradeFacts).toHaveLength(1)
    expect(gradeFacts[0].value).toContain('91٪')
    expect(gradeFacts[0].value).not.toContain('الحالة مكتمل')

    const summaryFacts = academicTranscriptToFacts(data, 'p1', 'summary')
    expect(summaryFacts).toHaveLength(1)
    expect(summaryFacts[0].value).toContain('مكتمل')
    expect(summaryFacts[0].value).toContain('91٪')
  })

  test('libraryToTypedFacts in explain mode refuses unreadable or zero-excerpt materials', () => {
    const explainPlan = { tools: [{ name: 'library.explain' as const }], excluded: [], strictSource: true }
    const hiddenItem: CampusLibraryRead = {
      status: 'ok',
      mode: 'explain',
      libraryEntitled: false,
      truncated: false,
      items: [
        { kind: 'book', title: 'كتاب محجوب', programTitle: 'برنامج أ', semester: 1, readable: false, downloadable: false },
      ],
    }
    const denied = libraryToTypedFacts(hiddenItem, explainPlan)
    expect(denied).toHaveLength(1)
    expect(denied[0].outcome).toBe('denied')
    expect(denied[0].value).not.toContain('كتاب محجوب')

    const noExcerptItem: CampusLibraryRead = {
      status: 'ok',
      mode: 'explain',
      libraryEntitled: true,
      truncated: false,
      items: [
        { kind: 'book', title: 'كتاب بلا مقتطف', programTitle: 'برنامج أ', semester: 1, readable: true, downloadable: false, excerpts: [] },
      ],
    }
    const empty = libraryToTypedFacts(noExcerptItem, explainPlan)
    expect(empty).toHaveLength(1)
    expect(empty[0].outcome).toBe('empty')
    expect(empty[0].value).not.toContain('كتاب بلا مقتطف')

    const locked = libraryToTypedFacts({ status: 'exam_locked' }, explainPlan)
    expect(locked[0].outcome).toBe('denied')
  })
})

describe('Stage 7 Axis 4 — campusScopedDashboardHref & separated appeal/reopen/extension destinations', () => {
  test('campusScopedDashboardHref pins campusProgramScope=1 across all programme dashboard routes', () => {
    for (const href of [
      '/dashboard/program/prog-a?section=appeals',
      '/dashboard/program/prog-a?section=schedule',
      '/dashboard/program/prog-a?section=units',
      '/dashboard/program/prog-a?section=exams',
      '/dashboard/program/prog-a?section=assignments',
      '/dashboard/program/prog-a?tab=supervision',
      '/dashboard/program/prog-a?tab=supervision&campusMeeting=1',
      '/dashboard/program/prog-a?tab=lectures',
      '/dashboard/program/prog-a?tab=thesis',
    ]) {
      const scoped = campusScopedDashboardHref(href)
      expect(scoped, href).toBe(href + '&campusProgramScope=1')
      const url = new URL(scoped, 'http://localhost')
      expect(campusDashboardProgramme(url.pathname, url.search)).toBe('prog-a')
    }
    expect(campusScopedDashboardHref('/dashboard/program/prog-a')).toBe('/dashboard/program/prog-a?campusProgramScope=1')
    expect(campusScopedDashboardHref('/dashboard?tab=payments')).toBe('/dashboard?tab=payments')
  })

  test('separates grade appeals, exam reopen, assignment reopen, and extension destinations', () => {
    const ctx: CampusContext = {
      role: 'STUDENT',
      name: 'S',
      programs: [{ id: 'p-1', title: 'برنامج أ', state: 'active', study: true, supervisor: null }],
      cards: [],
    }
    const scope: CampusBoundScope = {
      kind: 'programme',
      role: 'STUDENT',
      actorId: 's1',
      programId: 'p-1',
      enrollmentIds: ['e-1'],
      enrollmentPairs: [{ enrollmentId: 'e-1', programId: 'p-1' }],
      admissionIds: ['a-1'],
    }
    const mapping = [
      ['open_appeals', '/dashboard/program/p-1?section=appeals'],
      ['open_reopen_exam_appeal', '/dashboard/program/p-1?section=exams'],
      ['open_reopen_assignment_appeal', '/dashboard/program/p-1?section=assignments'],
      ['open_extension_request', '/dashboard/program/p-1?section=schedule'],
    ] as const
    for (const [kind, expectedHref] of mapping) {
      const action = parseCampusActionRequest('STUDENT', 'programme', { kind, programmeRef: 'only' })!
      const resolved = resolveCampusOfficialAction(action, scope, ctx)
      expect(resolved.status, kind).toBe('confirmation_required')
      if (resolved.status === 'confirmation_required') {
        expect(resolved.action.href, kind).toBe(expectedHref)
      }
    }
  })
})
