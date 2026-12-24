/// <reference types="bun-types" />
import { describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'

// زر التماس إعادة الفتح على شاشة امتحان الوحدة المغلق:
// الطالب الذي يأتي ليقدّم امتحان وحدة انتهت نافذتها كان يرى رسالة
// الرفض فقط، بلا أي زر يقدّم منه الالتماس — والزر الوحيد كان على
// بطاقة الواجب (التماس مختلف بمكانه، وإن كان الالتماس نفسه على
// مستوى الوحدة). هذا الملف يثبّت: مسار التفاصيل يرفق سياق الوحدة
// مع رفض UNIT_WINDOW_ENDED، وشاشة الامتحان تركّب زر الالتماس
// من ذلك السياق، وبطاقة الواجب تبقى كما هي بلا أي تغيير.
// التشغيل: bun test tests/academic/unit-exam-window-appeal.test.ts (منفردًا)

const PROGRAM = { category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2 }
const UNITS = [
  { id: 'u1a', semester: 1, order: 1 },
  { id: 'u1b', semester: 1, order: 2 },
  { id: 'u2', semester: 2, order: 1 },
]

const state = { grant: false }

function makeDb() {
  const enrollment = {
    id: 'enr1',
    userId: 'u1',
    programId: 'p1',
    status: 'ACTIVE',
    // قبل 30 يومًا: نافذة الوحدة الأولى (22 يومًا) انتهت قبل 8 أيام،
    // وفترة الفصل الأول (45 يومًا) ما زالت قائمة 15 يومًا — فيكون
    // الرفض من الوحدة وحدها، والمنحة ترفعه دون فتح فصل منتهٍ.
    createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000), academicStartedAt: null,
    extensionDays: 0,
    program: PROGRAM,
  }
  const exam = {
    id: 'ex1',
    status: 'READY',
    unitId: 'u1a',
    unit: { id: 'u1a', programId: 'p1', semester: 1, program: { id: 'p1', titleAr: 'برنامج' } },
  }
  return {
    exam: { findUnique: async () => exam },
    enrollment: { findUnique: async () => enrollment },
    examAttempt: { findFirst: async () => null },
    unit: { findMany: async () => UNITS },
    enrollmentSemesterState: { findUnique: async () => null },
    reopenAppeal: { findFirst: async () => (state.grant ? { id: 'grant-1' } : null) },
    question: { findMany: async () => [] },
  } as any
}

const db = makeDb()
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'u1', name: 'طالب' }) }))
mock.module('@/lib/exam-attempt-policy', () => ({
  DEFAULT_EXAM_MAX_ATTEMPTS: 3,
  EXAM_ATTEMPT_POLICY_SINCE: new Date('2026-10-17T00:00:00Z'),
  getExamMaxAttempts: async () => 3,
}))
mock.module('@/lib/exam-attempt-notifications', () => ({ notifyAttemptNeedsReview: async () => {} }))

const { GET } = await import('../../src/app/api/exam/detail/route')
const { api } = await import('../../src/lib/store')

function getDetail() {
  return GET(new NextRequest('http://localhost/api/exam/detail?examId=ex1'))
}

describe('التماس إعادة فتح امتحان الوحدة من شاشته المغلقة', () => {
  test('نافذة الوحدة المنتهية: 403 مع سياق الوحدة للالتماس', async () => {
    state.grant = false
    const res = await getDetail()
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.code).toBe('UNIT_WINDOW_ENDED')
    expect(body.data).toEqual({ programId: 'p1', semester: 1, unitId: 'u1a' })
  })

  test('عميل API يحفظ سياق الالتماس المتداخل داخل خطأ 403', async () => {
    state.grant = false
    const originalFetch = globalThis.fetch
    globalThis.fetch = Object.assign(async () => getDetail(), { preconnect: originalFetch.preconnect })
    try {
      let error: any = null
      try { await api('/api/exam/detail?examId=ex1') } catch (e) { error = e }
      expect(error?.status).toBe(403)
      expect(error?.code).toBe('UNIT_WINDOW_ENDED')
      expect(error?.data?.data).toEqual({ programId: 'p1', semester: 1, unitId: 'u1a' })
      expect(error?.data?.unitId).toBeUndefined()
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('مع منحة معتمدة: يمرّ حارس النافذة ولا يُرفق سياق التماس', async () => {
    state.grant = true
    const res = await getDetail()
    // تجاوز الحارس ثم توقف عند غياب الأسئلة المنشورة — لا رفض نافذة هنا.
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('EXAM_HAS_NO_QUESTIONS')
    expect(body.data).toBeUndefined()
  })

  test('شاشة الامتحان تركّب زر الالتماس من سياق الرفض فقط', () => {
    const root = join(import.meta.dir, '..', '..')
    const read = (p: string) => readFileSync(join(root, p), 'utf8')
    const view = read('src/components/aact/ExamView.tsx')
    expect(view).toContain("import { ReopenAppeal } from '@/components/aact/ReopenAppeal'")
    expect(view).toContain("if (e.code === 'UNIT_WINDOW_ENDED' && e.data?.data?.unitId)")
    expect(view).toContain('setData(null)')
    expect(view).toContain('setWindowEnded(')
    expect(view).toContain('<ReopenAppeal context="exam"')
    expect(view).toContain('if (windowEnded) {')
    const route = read('src/app/api/exam/detail/route.ts')
    expect(route).toContain("verdict.code === 'UNIT_WINDOW_ENDED'")
    expect(route).toContain('data: { programId: exam.unit.programId, semester: exam.unit.semester, unitId: exam.unitId }')
  })

  test('مكوّن الالتماس: نسخة الامتحان بنصها، ونسخة الواجب بلا أي تغيير', () => {
    const root = join(import.meta.dir, '..', '..')
    const read = (p: string) => readFileSync(join(root, p), 'utf8')
    const appeal = read('src/components/aact/ReopenAppeal.tsx')
    expect(appeal).toContain('التماس إعادة فتح الامتحان')
    expect(appeal).toContain('يمكنك تقديم هذا الامتحان الآن رغم انتهاء نافذته')
    expect(appeal).toContain("'/api/reopen-appeals'")
    expect(appeal).toContain('التماس إعادة فتح التسليم')
    expect(appeal).toContain('يمكنك تسليم هذا الواجب الآن رغم انتهاء موعده')
    expect(appeal).toContain('export const AssignmentReopenAppeal = ReopenAppeal')
    const dash = read('src/components/aact/DashboardView.tsx')
    expect(dash).toContain("import { AssignmentReopenAppeal } from '@/components/aact/ReopenAppeal'")
    expect(dash).toContain('<AssignmentReopenAppeal programId={a.programId} semester={a.semester} unitId={a.unitId ?? null} />')
  })
})


// Grade-review appeals are independent from requests to reopen an exam.
describe('grade review after submission deadline', () => {
  test('both grade appeal routes accept elapsed unsealed semesters and reject sealed results', async () => {
    const attempt = {
      id: 'graded-1', userId: 'u1', status: 'GRADED', appealStatus: 'NONE',
      exam: { title: 'Exam', programId: 'p1', semester: 1, unit: { id: 'u1a', title: 'Unit', programId: 'p1', semester: 1 } },
    }
    const enrollment = {
      id: 'enr1', userId: 'u1', programId: 'p1', status: 'ACTIVE', certificateNo: null,
      createdAt: new Date(Date.now() - 60 * 86400000), academicStartedAt: null, extensionDays: 0, renewedUntil: null, program: PROGRAM,
    }
    let sealed = false
    let closed = false
    let writes = 0
    let humanSupervisor = true
    const notices: { userId: string; title: string; link: string }[] = []
    let certified = false
    let enrolled = true
    const store = {
      findUnique: async () => attempt,
      updateMany: async ({ where, data }: any) => {
        expect(where).toEqual({ id: 'graded-1', userId: 'u1', status: 'GRADED', appealStatus: 'NONE' })
        expect(data.appealStatus).toBe('PENDING')
        writes++
        return { count: 1 }
      },
      findMany: async ({ where, select }: any) => {
        expect(where.userId).toBe('u1')
        expect(where.status).toBe('GRADED')
        expect(where.exam.unit?.programId ?? where.exam.programId).toBe('p1')
        expect(select.answers).toBeUndefined()
        const base = { ...attempt, score: 70, submittedAt: null, appealResponse: null }
        return [base, { ...base, id: 'pending', appealStatus: 'PENDING' }, { ...base, id: 'reviewed', appealStatus: 'REVIEWED', appealResponse: 'Review complete', finalScore: 82 }]
      },
    }
    const appealDb = {
      enrollment: { findUnique: async () => enrolled ? { ...enrollment, status: certified ? 'CERTIFIED' : 'EXPIRED' } : null },
      enrollmentSemesterState: { findUnique: async () => closed ? { status: 'CLOSED' } : null, findMany: async () => closed ? [{ semester: 1 }] : [] },
      semesterResultApproval: { findUnique: async () => sealed ? { id: 'approved' } : null, findMany: async () => sealed ? [{ semester: 1 }] : [] },
      programExamAttempt: store, examAttempt: store,
      user: {
        findMany: async () => [{ id: 'admin', email: 'admin@example.test' }],
        findUnique: async ({ where }: any) => {
          expect(['supervisor-p1', 'supervisor-p2']).toContain(where.id)
          return { role: 'SUPERVISOR', status: 'ACTIVE', email: 'supervisor@example.test' }
        },
      },
      admissionApplication: {
        // Emulate a newer unassigned admission and another program's supervisor.
        findFirst: async ({ where }: any) => {
          expect(where.userId).toBe('u1')
          if (where.programId !== 'p1') return { supervisorId: 'supervisor-p2', supervisionMode: 'HUMAN' }
          if (where.supervisorId?.not !== null) return { supervisorId: null }
          return humanSupervisor ? { supervisorId: 'supervisor-p1', supervisionMode: 'HUMAN' } : null
        },
      },
      notification: { createMany: async ({ data }: { data: typeof notices }) => {
        notices.push(...data)
        return { count: data.length }
      } },
      $transaction: async <T,>(run: (tx: unknown) => Promise<T>): Promise<T> => run(appealDb),
      unit: { findMany: async () => UNITS },
    }
    mock.module('@/lib/db', () => ({ db: appealDb }))
    mock.module('@/lib/enrollment-completion', () => ({ registerGraduationRequest: async () => null }))
    mock.module('@/lib/semester-raise-hooks', () => ({ matureSemesterRaisesAfterGrading: async () => {} }))
    try {
      const unit = await import('../../src/app/api/unit-exam/appeal/route')
      const semester = await import('../../src/app/api/program-exam/appeal/route')
      const { submissionWindowCheck } = await import('../../src/lib/semester-lifecycle')
      const period = await submissionWindowCheck(appealDb, { enrollment, program: PROGRAM, semester: 1 })
      expect(period.ok).toBe(false)
      const history = () => semester.GET(new NextRequest('http://localhost/api/program-exam/appeal?programId=p1'))
      const historyResponse = await history()
      expect(historyResponse.status).toBe(200)
      const historyRows = (await historyResponse.json()).attempts
      expect(historyRows).toHaveLength(6)
      expect(historyRows.filter((row: any) => row.canAppeal).map((row: any) => row.kind)).toEqual(['UNIT', 'SEMESTER'])
      expect(historyRows.find((row: any) => row.kind === 'SEMESTER' && row.status === 'REVIEWED').score).toBe(82)
      expect(historyRows.filter((row: any) => row.status === 'REVIEWED').every((row: any) => row.response === 'Review complete')).toBe(true)
      expect(writes).toBe(0)
      sealed = true
      expect((await (await history()).json()).attempts.every((row: any) => !row.canAppeal)).toBe(true)
      sealed = false; closed = true
      expect((await (await history()).json()).attempts.every((row: any) => !row.canAppeal)).toBe(true)
      closed = false; certified = true
      expect((await (await history()).json()).attempts.every((row: any) => !row.canAppeal)).toBe(true)
      certified = false; humanSupervisor = false
      expect((await (await history()).json()).attempts.filter((row: any) => row.canAppeal).map((row: any) => row.kind)).toEqual(['UNIT', 'SEMESTER'])
      humanSupervisor = true; enrolled = false
      expect((await history()).status).toBe(404)
      enrolled = true
      const post = () => new NextRequest('http://localhost/api/appeal', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId: attempt.id, reason: 'Please review the graded answer' }),
      })
      const status = () => unit.GET(new NextRequest('http://localhost/api/unit-exam/appeal?attemptId=graded-1'))
      expect((await (await status()).json()).canAppeal).toBe(true)
      humanSupervisor = false
      expect((await (await status()).json()).canAppeal).toBe(true)
      expect((await unit.POST(post())).status).toBe(200)
      expect(writes).toBe(1)
      expect(notices.map(({ userId, title, link }) => ({ userId, title, link }))).toEqual([
        { userId: 'admin', title: 'التماس مراجعة على امتحان وحدة', link: 'admin' },
      ])
      sealed = true
      expect((await (await status()).json()).canAppeal).toBe(false)
      expect((await unit.POST(post())).status).toBe(409)
      sealed = false; closed = true
      expect((await (await status()).json()).canAppeal).toBe(false)
      closed = false; certified = true
      expect((await (await status()).json()).canAppeal).toBe(false)
      certified = false
      expect(writes).toBe(1)
      humanSupervisor = true
      for (const route of [unit, semester]) {
        sealed = false; closed = false
        const before = writes
        expect((await route.POST(post())).status).toBe(200)
        expect(writes).toBe(before + 1)
        sealed = true
        let response = await route.POST(post())
        expect(response.status).toBe(409)
        expect((await response.json()).code).toBe('SEMESTER_CLOSED')
        sealed = false; closed = true
        response = await route.POST(post())
        expect(response.status).toBe(409)
        expect((await response.json()).code).toBe('SEMESTER_CLOSED')
        expect(writes).toBe(before + 1)
      }
      expect(notices.map(({ userId, title, link }) => ({ userId, title, link }))).toEqual([
        { userId: 'admin', title: 'التماس مراجعة على امتحان وحدة', link: 'admin' },
        { userId: 'admin', title: 'التماس مراجعة على امتحان وحدة', link: 'admin' },
        { userId: 'supervisor-p1', title: 'التماس مراجعة جديد من طالبك', link: '/?view=supervisor' },
        { userId: 'admin', title: 'اعتراض جديد على نتيجة امتحان', link: 'admin' },
        { userId: 'supervisor-p1', title: 'اعتراض جديد على نتيجة امتحان', link: 'admin' },
      ])
    } finally {
      mock.module('@/lib/db', () => ({ db }))
    }
  })
})
