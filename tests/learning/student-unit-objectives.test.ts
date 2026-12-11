import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { studentUnitObjectives } from '../../src/lib/student-unit-objectives'

const content = [{ heading: 'الحوكمة', body: 'نص الدرس الأصلي' }]
let raw: string | null = null
let authenticated = true
let enrollmentStatus: string | null = 'ACTIVE'
const findBooks = mock(async () => [])
mock.module('@/lib/auth', () => ({ requireUser: async () => {
  if (!authenticated) throw new Error('UNAUTHORIZED')
  return { id: 'student-1' }
} }))
mock.module('@/lib/db', () => ({ db: {
  unit: { findUnique: async () => ({ id: 'unit-1', order: 1, semester: 1, programId: 'program-1', cohortCurriculumVersionId: null,
    program: { id: 'program-1', titleAr: 'برنامج', slug: 'program', category: 'DIPLOMA' },
    title: 'درس', summary: 'ملخص', content: JSON.stringify(content), objectives: raw, exam: null }) },
  // Include the program relation returned by the real enrollment query.
  enrollment: { findUnique: async () => enrollmentStatus
    ? { id: 'enrollment-1', status: enrollmentStatus, program: { learningPlan: null } }
    : null },
  book: { findMany: findBooks }, programExam: { findMany: async () => [] },
} }))
mock.module('@/lib/tuition-installments', () => ({ getStudentTuitionPlan: async () => null }))
const { GET } = await import('../../src/app/api/unit/route')
const request = () => GET(new NextRequest('https://example.test/api/unit?id=unit-1'))
beforeEach(() => { raw = null; authenticated = true; enrollmentStatus = 'ACTIVE'; findBooks.mockClear() })

test('student unit keeps the lesson and the editor’s plain-text Arabic objectives with their order', async () => {
  raw = '[تمهيد] وصف المفهوم، تحليل الموقف\nمقارنة الحلول, كتابة تقرير'
  const response = await request()
  expect(response.status).toBe(200)
  expect((await response.json()).unit).toMatchObject({
    content, objectives: ['[تمهيد] وصف المفهوم', 'تحليل الموقف', 'مقارنة الحلول', 'كتابة تقرير'],
  })
})
test('corrupt objectives alone do not hide valid lesson content or break the array contract', async () => {
  for (raw of ['["broken",', '[bad', '{"broken":', '{"unexpected":true}', 'null', '2', null]) {
    const response = await request()
    expect(response.status).toBe(200)
    expect((await response.json()).unit).toMatchObject({ content, objectives: [] })
  }
})
test('retains all canonical text entries verbatim, including punctuation, without stringifying other data', () => {
  const text = Array.from({length: 16}, (_, i) => i + ': قارن، ثم اشرح')
  expect(studentUnitObjectives(JSON.stringify([null, ...text, {}, 4, true, '  ']))).toEqual(text)
  expect(studentUnitObjectives('"قارن، ثم اشرح"')).toEqual(['قارن، ثم اشرح'])
})
test('legacy text does not change authentication, enrollment, or payment outcomes', async () => {
  raw = 'هدف الدرس القديم'
  authenticated = false
  expect((await request()).status).toBe(401)
  authenticated = true
  enrollmentStatus = null
  expect((await request()).status).toBe(403)
  enrollmentStatus = 'PENDING_PAYMENT'
  const pending = await request()
  expect(pending.status).toBe(402)
  expect(await pending.json()).toMatchObject({ code: 'PENDING_PAYMENT' })
  expect(findBooks).not.toHaveBeenCalled()
})
