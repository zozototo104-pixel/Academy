import { describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import {
  DISTRACTOR_RATIONALE_CONSISTENCY_RULE,
  detectDistractorRationaleContradictions,
  detectExamDistractorRationaleContradictions,
  normalizeDistractorRationaleEntries,
  serializeDistractorRationalesSafe,
} from '@/lib/distractor-rationale-consistency'
import { buildVerifierPrompt } from '@/lib/question-verifier'

const Q2_FIXED_RATIONALE =
  'اختيار «خطأ» غير صحيح؛ العبارة صحيحة لأن الإجراءات المذكورة (تسجيل الموقع ووحدة القياس ووقت القطع، وإيقاف الحركات عند الموقع أو تسجيلها منفصلة) تتطابق حرفيًا مع ما ورد في المصدر قبل عملية العد.'

const auditEvents: Array<{ action: string; entity: string; entityId: string; details: string }> = []
let mockQuestion: Record<string, unknown> = {}
let mockBankItem: Record<string, unknown> = {}
const statusUpdates: string[] = []
let failAuditInsert = false

mock.module('@/lib/auth', () => ({
  requireAdmin: async () => ({ id: 'admin-1', name: 'QA Admin', role: 'ADMIN' }),
}))
mock.module('@/lib/notify', () => ({
  audit: async (_actor: unknown, action: string, entity: string, entityId: string, details: string) => {
    auditEvents.push({ action, entity, entityId, details })
  },
  notify: async () => {},
}))
mock.module('@/lib/mailer', () => ({ emailExamPublished: async () => {} }))
mock.module('@/lib/settings', () => ({ getSetting: async () => '50' }))

function makeDbClient(txState?: {
  pendingQuestionStatus?: string
  pendingBankPatch?: Record<string, unknown>
  pendingAudit?: { action: string; entity: string; entityId: string; details: string }
}) {
  return {
    programExam: {
      findUnique: async () => ({
        id: 'exam-1',
        title: 'امتحان تجريبي',
        status: 'REVIEW',
        semester: 1,
        generatedBy: 'QUESTION_BANK',
        questions: [mockQuestion],
      }),
      update: async () => ({}),
    },
    programQuestion: {
      findUnique: async () => ({ ...mockQuestion, exam: { id: 'exam-1', title: 'امتحان تجريبي' } }),
      findMany: async () => [mockQuestion],
      update: async ({ data }: { data: { status?: string; distractorRationales?: string | null } }) => {
        if (txState) {
          if (data.status) txState.pendingQuestionStatus = data.status
          return { ...mockQuestion, ...data }
        }
        if (data.status) statusUpdates.push(data.status)
        mockQuestion = { ...mockQuestion, ...data }
        return mockQuestion
      },
    },
    questionBankItem: {
      findUnique: async () => mockBankItem,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (txState) {
          txState.pendingBankPatch = data
          return { ...mockBankItem, ...data }
        }
        mockBankItem = { ...mockBankItem, ...data }
        return mockBankItem
      },
    },
    auditLog: {
      create: async ({ data }: { data: { action: string; entity: string; entityId: string; details: string } }) => {
        if (failAuditInsert) throw new Error('SYNTHETIC_AUDIT_DB_FAILURE')
        if (txState) {
          txState.pendingAudit = data
          return data
        }
        auditEvents.push(data)
        return data
      },
    },
    book: {
      findFirst: async () => null,
    },
  }
}

mock.module('@/lib/db', () => ({
  db: {
    ...makeDbClient(),
    $transaction: async <T>(fn: (tx: ReturnType<typeof makeDbClient>) => Promise<T>): Promise<T> => {
      const txState: {
        pendingQuestionStatus?: string
        pendingBankPatch?: Record<string, unknown>
        pendingAudit?: { action: string; entity: string; entityId: string; details: string }
      } = {}
      const result = await fn(makeDbClient(txState))
      // Commit staged changes only if the transaction callback succeeded.
      if (txState.pendingQuestionStatus) {
        statusUpdates.push(txState.pendingQuestionStatus)
        mockQuestion = { ...mockQuestion, status: txState.pendingQuestionStatus }
      }
      if (txState.pendingBankPatch) {
        mockBankItem = { ...mockBankItem, ...txState.pendingBankPatch }
      }
      if (txState.pendingAudit) {
        auditEvents.push(txState.pendingAudit)
      }
      return result
    },
  },
}))

const { PROGRAM_EXAM_BACKFILL_SYSTEM_PROMPT } = await import('@/lib/program-exam-assembly')
const route = await import('@/app/api/admin/program-exam-questions/route')
const bankRoute = await import('@/app/api/admin/question-bank/route')
const bankDetailRoute = await import('@/app/api/admin/question-bank/[id]/route')

describe('distractor rationale consistency rules & audited atomic overrides', () => {
  test('accepts the exact corrected Q2 rationale for a TF=true question without false positives', () => {
    const res = detectDistractorRationaleContradictions({
      type: 'TF',
      options: JSON.stringify(['صح', 'خطأ']),
      correctAnswer: '0',
      distractorRationales: JSON.stringify([Q2_FIXED_RATIONALE]),
    })
    expect(res.ok).toBe(true)
    expect(res.reasons).toEqual([])
  })

  test('detects contradictory TF rationales for both true and false keys while allowing valid negations', () => {
    const badTrue = detectDistractorRationaleContradictions({
      type: 'TF',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      distractorRationales: ['العبارة خاطئة لأن الإجراءات غير مذكورة في المصدر.'],
    })
    expect(badTrue.ok).toBe(false)
    expect(badTrue.reasons[0]).toContain('«صح»')

    const badFalse = detectDistractorRationaleContradictions({
      type: 'TF',
      options: ['صح', 'خطأ'],
      correctAnswer: '1',
      distractorRationales: ['العبارة صحيحة وتطابق نص المصدر بالكامل.'],
    })
    expect(badFalse.ok).toBe(false)
    expect(badFalse.reasons[0]).toContain('«خطأ»')

    const validFalse = detectDistractorRationaleContradictions({
      type: 'TF',
      options: ['صح', 'خطأ'],
      correctAnswer: 'خطأ',
      distractorRationales: ['اختيار «صح» غير صحيح؛ العبارة غير صحيحة لأن المصدر يشترط العكس.'],
    })
    expect(validFalse.ok).toBe(true)
  })

  test('detects MCQ rationale targeting the correct option index or calling the correct option wrong', () => {
    const res = detectExamDistractorRationaleContradictions([
      {
        id: 'q-mcq',
        order: 3,
        type: 'MCQ',
        options: JSON.stringify(['أ', 'ب', 'ج', 'د']),
        correctAnswer: '2',
        distractorRationales: JSON.stringify([{ optionIndex: 2, option: 'ج', reason: 'هذا الخيار خاطئ' }]),
      },
    ])
    expect(res.ok).toBe(false)
    expect(res.byQuestionId['q-mcq']?.length).toBeGreaterThan(0)
    expect(res.details[0]).toContain('السؤال 3')
  })

  test('backfill prompt includes consistency rule and verifier prompt carries distractorRationales', () => {
    expect(PROGRAM_EXAM_BACKFILL_SYSTEM_PROMPT).toContain(DISTRACTOR_RATIONALE_CONSISTENCY_RULE)
    const prompt = buildVerifierPrompt(
      {
        type: 'TF',
        text: 'عبارة تجريبية',
        options: ['صح', 'خطأ'],
        correctAnswer: 'صح',
        distractorRationales: ['العبارة خاطئة'],
        sourceEvidence: 'دليل نصي',
      },
      'نص المصدر الأصلي مع دليل نصي.',
    )
    expect(prompt).toContain('distractorRationales:')
    expect(prompt).toContain('العبارة خاطئة')
  })

  test('long rationales preserve valid JSON completely or reject explicitly without silent truncation', () => {
    // 4 long rationales (~480 chars each => ~1950+ serialized chars): must persist intact!
    const fourLong = [1, 2, 3, 4].map(
      (n) => `تبرير مفصل للخيار رقم ${n}: ${'هذا الخيار غير صحيح لأنه يخالف القاعدة المذكورة في الدليل الأكاديمي الأصلي '.repeat(6).trim()}`,
    )
    const saved = serializeDistractorRationalesSafe(fourLong)
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.value).not.toBeNull()
      expect(saved.value!.length).toBeGreaterThan(1800)
      const roundTripped = normalizeDistractorRationaleEntries(saved.value)
      expect(roundTripped).toHaveLength(4)
      expect(roundTripped.map((r) => r.reason)).toEqual(fourLong)
    }

    // Over-limit single item (>800 chars) or total (>4000 chars) must be explicitly rejected.
    const tooLongItem = serializeDistractorRationalesSafe(['أ'.repeat(850)])
    expect(tooLongItem.ok).toBe(false)

    const tooLongTotal = serializeDistractorRationalesSafe([
      'أ'.repeat(750), 'ب'.repeat(750), 'ج'.repeat(750),
      'د'.repeat(750), 'ه'.repeat(750), 'و'.repeat(750),
    ])
    expect(tooLongTotal.ok).toBe(false)
  })

  test('program-exam PATCH APPROVE enforces atomic override + audit rollback on audit insert failure', async () => {
    auditEvents.length = 0
    statusUpdates.length = 0
    failAuditInsert = false
    mockQuestion = {
      id: 'q-bad',
      order: 2,
      type: 'TF',
      text: 'سؤال تجريبي بتبرير متناقض',
      options: JSON.stringify(['صح', 'خطأ']),
      correctAnswer: '0',
      modelAnswer: null,
      sourceEvidence: 'دليل حرفي من المصدر',
      sourceBookTitle: 'كتاب',
      sourceChapter: null,
      sourceLocator: 'ص 1',
      cognitiveSkill: 'UNDERSTAND',
      difficulty: 'EASY',
      correctRationale: 'العبارة صحيحة وفق الدليل',
      distractorRationales: JSON.stringify(['العبارة خاطئة ولا تطابق المصدر.']),
      qualityFlags: '["SOURCE_GROUNDED"]',
      reviewNotes: null,
      points: 2,
      status: 'PENDING_REVIEW',
    }

    const getRes = await route.GET(new NextRequest('http://x/api/admin/program-exam-questions?examId=exam-1'))
    expect(getRes.status).toBe(200)
    const getBody = await getRes.json()
    expect(getBody.questions[0].distractorRationaleIssues.length).toBeGreaterThan(0)

    const blockedNoOverride = await route.PATCH(new NextRequest('http://x/api/admin/program-exam-questions', {
      method: 'PATCH',
      body: JSON.stringify({ questionId: 'q-bad', action: 'APPROVE' }),
    }))
    expect(blockedNoOverride.status).toBe(409)
    expect((await blockedNoOverride.json()).code).toBe('DISTRACTOR_RATIONALE_CONTRADICTION')
    expect(statusUpdates).toEqual([])

    // Audit insert failure must roll back the approval and return 500 (never 200).
    failAuditInsert = true
    const failedAudit = await route.PATCH(new NextRequest('http://x/api/admin/program-exam-questions', {
      method: 'PATCH',
      body: JSON.stringify({
        questionId: 'q-bad',
        action: 'APPROVE',
        overrideDistractorRationale: true,
        overrideReason: 'تمت مراجعة الصياغة أكاديمياً واعتمادها استثنائياً',
      }),
    }))
    expect(failedAudit.status).toBe(500)
    expect(statusUpdates).toEqual([])
    expect(mockQuestion.status).toBe('PENDING_REVIEW')

    // With healthy audit DB, approval + audit commit together atomically.
    failAuditInsert = false
    const approvedWithReason = await route.PATCH(new NextRequest('http://x/api/admin/program-exam-questions', {
      method: 'PATCH',
      body: JSON.stringify({
        questionId: 'q-bad',
        action: 'APPROVE',
        overrideDistractorRationale: true,
        overrideReason: 'تمت مراجعة الصياغة أكاديمياً واعتمادها استثنائياً',
      }),
    }))
    expect(approvedWithReason.status).toBe(200)
    expect(statusUpdates).toEqual(['PUBLISHED'])
    const overrideAudit = auditEvents.find((e) => e.action === 'OVERRIDE_DISTRACTOR_RATIONALE' && e.entity === 'ProgramQuestion')
    expect(overrideAudit).toBeDefined()
    expect(overrideAudit?.entityId).toBe('q-bad')
    expect(overrideAudit?.details).toContain('تمت مراجعة الصياغة أكاديمياً')
  })

  test('QuestionBankItem PATCH enforces atomic audit rollback, 4 long rationales round-trip, and explicit 400 on over-limit', async () => {
    auditEvents.length = 0
    failAuditInsert = false
    mockBankItem = {
      id: 'cmxc3epk2001kmi02y4zc8j55',
      programId: 'qa-flex-cefb7bd4cb-classic',
      bookId: null,
      type: 'TF',
      text: 'سؤال صح/خطأ من الكتاب',
      options: JSON.stringify(['صح', 'خطأ']),
      correctAnswer: '0',
      cognitiveSkill: 'REMEMBER',
      difficulty: 'EASY',
      sourceBookTitle: 'Inventory Control in Practice',
      distractorRationales: JSON.stringify(['العبارة خاطئة لأن الإجراءات المذكورة في النص تتطابق حرفياً مع ما ورد قبل عملية العد.']),
      qualityFlags: '["SOURCE_GROUNDED"]',
      reviewNotes: null,
      status: 'PENDING_REVIEW',
    }

    const detailRes = await bankDetailRoute.GET(
      new NextRequest('http://x/api/admin/question-bank/cmxc3epk2001kmi02y4zc8j55'),
      { params: Promise.resolve({ id: 'cmxc3epk2001kmi02y4zc8j55' }) },
    )
    expect(detailRes.status).toBe(200)
    expect((await detailRes.json()).item.distractorRationaleIssues.length).toBeGreaterThan(0)

    const blocked = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({ id: 'cmxc3epk2001kmi02y4zc8j55', status: 'APPROVED' }),
    }))
    expect(blocked.status).toBe(409)

    // Audit insert failure must roll back QuestionBankItem approval and return 500.
    failAuditInsert = true
    const failedBankAudit = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        status: 'APPROVED',
        overrideDistractorRationale: true,
        overrideReason: 'اعتماد إداري مؤقت بتعليل واضح ومكتوب',
      }),
    }))
    expect(failedBankAudit.status).toBe(500)
    expect(mockBankItem.status).toBe('PENDING_REVIEW')

    // With healthy audit DB, approval + audit commit atomically.
    failAuditInsert = false
    const overridden = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        status: 'APPROVED',
        overrideDistractorRationale: true,
        overrideReason: 'اعتماد إداري مؤقت بتعليل واضح ومكتوب',
      }),
    }))
    expect(overridden.status).toBe(200)
    expect(mockBankItem.status).toBe('APPROVED')
    const bankOverrideAudit = auditEvents.find(
      (e) => e.action === 'OVERRIDE_DISTRACTOR_RATIONALE' && e.entity === 'QuestionBankItem',
    )
    expect(bankOverrideAudit).toBeDefined()
    expect(bankOverrideAudit?.entityId).toBe('cmxc3epk2001kmi02y4zc8j55')

    // 4 long rationales (>1800 serialized chars) must save completely intact as valid JSON.
    const fourLong = [1, 2, 3, 4].map(
      (n) => `خيار ${n} غير صحيح: ${'لا يطابق الإجراءات المذكورة حرفيًا في نص الكتاب المرجعي المعتمد '.repeat(7).trim()}`,
    )
    const longEdit = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        distractorRationales: fourLong,
      }),
    }))
    expect(longEdit.status).toBe(200)
    const longBody = await longEdit.json()
    expect(normalizeDistractorRationaleEntries(longBody.item.distractorRationales).map((r) => r.reason)).toEqual(fourLong)

    // Over-limit rationales must be rejected explicitly with HTTP 400 (never silently dropped).
    const overLimitEdit = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        distractorRationales: ['أ'.repeat(900)],
      }),
    }))
    expect(overLimitEdit.status).toBe(400)

    // Saving Q2 exact fixed text leaves zero issues without any override needed.
    const edited = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        distractorRationales: [Q2_FIXED_RATIONALE],
      }),
    }))
    expect(edited.status).toBe(200)
    expect((await edited.json()).item.distractorRationaleIssues).toEqual([])
  })
})
