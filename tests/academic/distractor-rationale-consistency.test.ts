import { describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import {
  DISTRACTOR_RATIONALE_CONSISTENCY_RULE,
  detectDistractorRationaleContradictions,
  detectExamDistractorRationaleContradictions,
} from '@/lib/distractor-rationale-consistency'
import { buildVerifierPrompt } from '@/lib/question-verifier'

const Q2_FIXED_RATIONALE =
  'اختيار «خطأ» غير صحيح؛ العبارة صحيحة لأن الإجراءات المذكورة (تسجيل الموقع ووحدة القياس ووقت القطع، وإيقاف الحركات عند الموقع أو تسجيلها منفصلة) تتطابق حرفيًا مع ما ورد في المصدر قبل عملية العد.'

const auditEvents: Array<{ action: string; targetType: string; targetId: string; detail: string }> = []
let mockQuestion: Record<string, unknown> = {}
const statusUpdates: string[] = []

mock.module('@/lib/auth', () => ({
  requireAdmin: async () => ({ id: 'admin-1', name: 'QA Admin', role: 'ADMIN' }),
}))
mock.module('@/lib/notify', () => ({
  audit: async (_actor: unknown, action: string, targetType: string, targetId: string, detail: string) => {
    auditEvents.push({ action, targetType, targetId, detail })
  },
  notify: async () => {},
}))
mock.module('@/lib/mailer', () => ({ emailExamPublished: async () => {} }))
mock.module('@/lib/settings', () => ({ getSetting: async () => '50' }))
const bankUpdates: Array<Record<string, unknown>> = []
let mockBankItem: Record<string, unknown> = {}

mock.module('@/lib/db', () => ({
  db: {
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
      update: async ({ data }: { data: { status?: string } }) => {
        if (data.status) statusUpdates.push(data.status)
        return mockQuestion
      },
    },
    questionBankItem: {
      findUnique: async () => mockBankItem,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        bankUpdates.push(data)
        mockBankItem = { ...mockBankItem, ...data }
        return mockBankItem
      },
    },
    book: {
      findFirst: async () => null,
    },
  },
}))

const { PROGRAM_EXAM_BACKFILL_SYSTEM_PROMPT } = await import('@/lib/program-exam-assembly')
const route = await import('@/app/api/admin/program-exam-questions/route')
const bankRoute = await import('@/app/api/admin/question-bank/route')
const bankDetailRoute = await import('@/app/api/admin/question-bank/[id]/route')

describe('distractor rationale consistency rules & admin review override', () => {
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

  test('GET exposes distractorRationaleIssues and PATCH APPROVE requires >=8-char override reason logged to audit', async () => {
    auditEvents.length = 0
    statusUpdates.length = 0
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
    const blockedBody = await blockedNoOverride.json()
    expect(blockedBody.code).toBe('DISTRACTOR_RATIONALE_CONTRADICTION')
    expect(blockedBody.details.length).toBeGreaterThan(0)
    expect(statusUpdates).toEqual([])

    const blockedShortReason = await route.PATCH(new NextRequest('http://x/api/admin/program-exam-questions', {
      method: 'PATCH',
      body: JSON.stringify({ questionId: 'q-bad', action: 'APPROVE', overrideDistractorRationale: true, overrideReason: 'قصير' }),
    }))
    expect(blockedShortReason.status).toBe(409)
    expect(statusUpdates).toEqual([])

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
    const overrideAudit = auditEvents.find((e) => e.action === 'OVERRIDE_DISTRACTOR_RATIONALE')
    expect(overrideAudit).toBeDefined()
    expect(overrideAudit?.targetType).toBe('ProgramQuestion')
    expect(overrideAudit?.targetId).toBe('q-bad')
    expect(overrideAudit?.detail).toContain('تمت مراجعة الصياغة أكاديمياً')
  })

  test('QuestionBankItem detail GET and PATCH enforce distractor-rationale edit and audited override', async () => {
    auditEvents.length = 0
    bankUpdates.length = 0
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
    const detailBody = await detailRes.json()
    expect(detailBody.item.distractorRationaleIssues.length).toBeGreaterThan(0)

    const blocked = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({ id: 'cmxc3epk2001kmi02y4zc8j55', status: 'APPROVED' }),
    }))
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('DISTRACTOR_RATIONALE_CONTRADICTION')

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
    const bankOverrideAudit = auditEvents.find(
      (e) => e.action === 'OVERRIDE_DISTRACTOR_RATIONALE' && e.targetType === 'QuestionBankItem',
    )
    expect(bankOverrideAudit).toBeDefined()
    expect(bankOverrideAudit?.targetId).toBe('cmxc3epk2001kmi02y4zc8j55')

    const edited = await bankRoute.PATCH(new NextRequest('http://x/api/admin/question-bank', {
      method: 'PATCH',
      body: JSON.stringify({
        id: 'cmxc3epk2001kmi02y4zc8j55',
        distractorRationales: [Q2_FIXED_RATIONALE],
      }),
    }))
    expect(edited.status).toBe(200)
    const editedBody = await edited.json()
    expect(editedBody.item.distractorRationaleIssues).toEqual([])
  })
})
