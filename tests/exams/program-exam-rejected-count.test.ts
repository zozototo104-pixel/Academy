import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { programExamNeedsContinuation, summarizeProgramExamQuestions } from '@/lib/program-exam-question-counts'

function makeQuestions(nonRejectedCount: number, rejectedCount: number) {
  const rows: Array<{
    id: string
    order: number
    type: string
    text: string
    points: number
    status: string
    options: string | null
    distractorRationales: string | null
    qualityFlags: string | null
  }> = []
  for (let i = 0; i < nonRejectedCount; i++) {
    rows.push({
      id: `q-valid-${i + 1}`,
      order: i + 1,
      type: i % 2 === 0 ? 'MCQ' : 'SHORT',
      text: `سؤال صالح ${i + 1}`,
      points: 2,
      status: i < 10 ? 'PUBLISHED' : 'PENDING_REVIEW',
      options: null,
      distractorRationales: null,
      qualityFlags: '["SOURCE_GROUNDED"]',
    })
  }
  for (let j = 0; j < rejectedCount; j++) {
    rows.push({
      id: `q-rejected-${j + 1}`,
      order: nonRejectedCount + j + 1,
      type: 'MCQ',
      text: `سؤال مرفوض ${j + 1}`,
      points: 2,
      status: 'REJECTED',
      options: null,
      distractorRationales: null,
      qualityFlags: '["SOURCE_GROUNDED"]',
    })
  }
  return rows
}

let fixtureExams: any[] = []
let fixtureExamDetail: any = null

const realAuth = await import('@/lib/auth')
const realNotify = await import('@/lib/notify')

mock.module('@/lib/auth', () => ({
  ...realAuth,
  requireAdmin: async () => ({ id: 'admin-1', name: 'Admin', role: 'ADMIN' }),
}))
mock.module('@/lib/notify', () => ({
  ...realNotify,
  audit: async () => {},
  notify: async () => {},
}))
mock.module('@/lib/db', () => ({
  db: {
    programExam: {
      findMany: async () => fixtureExams,
      findUnique: async () => fixtureExamDetail,
    },
    programExamAttempt: {
      groupBy: async () => [],
      count: async () => 0,
    },
    questionBankItem: {
      groupBy: async () => [],
    },
    unit: {
      findMany: async () => [{ id: 'u1', semester: 1 }],
    },
  },
}))

const listRoute = await import('../../src/app/api/admin/program-exams/route')
const progressRoute = await import('../../src/app/api/admin/program-exams/progress/route')
const reviewQuestionsRoute = await import('../../src/app/api/admin/program-exam-questions/route')

describe('program exam non-rejected question counts and REVIEW shortage consistency', () => {
  test('79 non-rejected + 1 rejected reports 79/80 consistently in initial list and progress poll while preserving the rejected row in review', async () => {
    const questions = makeQuestions(79, 1)
    const createdAt = new Date('2026-12-06T12:00:00.000Z')
    fixtureExams = [{
      id: 'exam-79-plus-1',
      title: 'امتحان الفصل الأول',
      status: 'REVIEW',
      semester: 1,
      errorNote: null,
      durationMin: 160,
      passScore: 60,
      booksUsed: 'بنك المعرفة V2',
      createdAt,
      questions,
    }]
    fixtureExamDetail = {
      id: 'exam-79-plus-1',
      title: 'امتحان الفصل الأول',
      status: 'REVIEW',
      semester: 1,
      generatedBy: 'AI',
      questions,
    }

    const listRes = await listRoute.GET(new NextRequest('http://localhost/api/admin/program-exams?programId=prog-1&includeQuestions=1'))
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json()
    expect(listBody.exams).toHaveLength(1)
    const listed = listBody.exams[0]
    expect(listed.questionCount).toBe(79)
    expect(listed.rejectedCount).toBe(1)
    expect(listed.pendingReview).toBe(69)
    expect(listed.totalPoints).toBe(79 * 2)
    expect(listed.byType).toEqual({ MCQ: 40, SHORT: 39 })
    // includeQuestions=1 keeps all 80 rows including the rejected question.
    expect(listed.questions).toHaveLength(80)
    expect(listed.questions.filter((q: any) => q.status === 'REJECTED')).toHaveLength(1)

    const progressRes = await progressRoute.GET(new NextRequest('http://localhost/api/admin/program-exams/progress?programId=prog-1'))
    expect(progressRes.status).toBe(200)
    const progressBody = await progressRes.json()
    expect(progressBody.exams).toHaveLength(1)
    const polled = progressBody.exams[0]
    expect(polled.questionCount).toBe(79)
    expect(polled.rejectedCount).toBe(1)
    expect(polled.pendingReview).toBe(69)
    expect(polled.totalPoints).toBe(79 * 2)
    expect(polled.byType).toEqual(listed.byType)

    // Review dialog endpoint preserves the rejected question for human inspection.
    const reviewRes = await reviewQuestionsRoute.GET(new NextRequest('http://localhost/api/admin/program-exam-questions?examId=exam-79-plus-1'))
    expect(reviewRes.status).toBe(200)
    const reviewBody = await reviewRes.json()
    expect(reviewBody.questions).toHaveLength(80)
    expect(reviewBody.questions.filter((q: any) => q.status === 'REJECTED')).toHaveLength(1)

    // Continuation gate triggers on 79/80 (shortage warning + continuation button shown).
    expect(programExamNeedsContinuation(listed.status, listed.questionCount, 80)).toBe(true)
    expect(listed.questionCount < 80).toBe(true)
  })

  test('80 non-rejected questions (with 0 or 1 rejected) satisfies the 80-question count and suppresses the shortage warning', async () => {
    const exact80 = summarizeProgramExamQuestions(makeQuestions(80, 0))
    expect(exact80.questionCount).toBe(80)
    expect(exact80.rejectedCount).toBe(0)
    expect(programExamNeedsContinuation('REVIEW', exact80.questionCount, 80)).toBe(false)

    const eightyPlusOneRejected = summarizeProgramExamQuestions(makeQuestions(80, 1))
    expect(eightyPlusOneRejected.questionCount).toBe(80)
    expect(eightyPlusOneRejected.rejectedCount).toBe(1)
    expect(programExamNeedsContinuation('REVIEW', eightyPlusOneRejected.questionCount, 80)).toBe(false)
  })

  test('AdminExamReview dialog uses nonRejectedCount for 80-question shortage and publish checks while keeping all rows in filter tabs', () => {
    const dialogSource = readFileSync('src/components/aact/AdminExamReview.tsx', 'utf8')
    expect(dialogSource).toContain("const nonRejectedCount = questions.filter((q) => q.status !== 'REJECTED').length")
    expect(dialogSource).toContain('questions.length > 0 && nonRejectedCount < FULL_EXAM_TARGET')
    expect(dialogSource).toContain('استكمال بقية الامتحان ({nonRejectedCount}/{FULL_EXAM_TARGET})')
    expect(dialogSource).toContain("examGeneratedBy !== 'QUESTION_BANK' && nonRejectedCount < FULL_EXAM_TARGET")
    expect(dialogSource).toContain("`الكل (${questions.length})`")
    expect(dialogSource).toContain("`مرفوضة (${questions.filter((q) => q.status === 'REJECTED').length})`")
  })
})
