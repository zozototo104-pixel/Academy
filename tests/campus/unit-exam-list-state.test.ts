import { expect, test } from 'bun:test'
import { unitExamListCopy, unitExamListState } from '../../src/lib/unit-exam-list-state'

test('unit exam list reports only known facts and keeps the official route for attempts and appeals', () => {
  expect(unitExamListCopy(unitExamListState('REVIEW', []), true).action).toBeNull()
  const attempt = (status: string, passed: boolean | null = null) => ({ status, passed })
  expect(unitExamListState('READY', [attempt('NEEDS_REVIEW'), attempt('GRADED', true)])).toBe('REVIEW')
  expect(unitExamListState('READY', [attempt('GRADED', true), attempt('STARTED')])).toBe('PASSED')
  expect(unitExamListState('READY', [attempt('SUBMITTED'), attempt('STARTED')])).toBe('GRADING')
  expect(unitExamListState('READY', [attempt('STARTED')])).toBe('STARTED')
  expect(unitExamListCopy('STARTED', false).action).toBe('متابعة المحاولة')
  expect(unitExamListState('READY', [attempt('GRADED', false), attempt('EXPIRED')])).toBe('UNCONFIRMED')
  expect(unitExamListCopy('UNCONFIRMED', false).action).toBe('التحقق من إتاحة الاختبار')
  expect(unitExamListCopy(undefined, true).action).toBe('التحقق من إتاحة الاختبار')
})

test('room rendering keeps appeal/review destinations and never advertises an unpublished test', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { CampusExam } = await import('../../src/components/campus/CampusExam')
  const html = renderToStaticMarkup(createElement(CampusExam, { refresh: () => {}, data: {
    program: { id: 'demo', titleAr: 'برنامج' }, enrollmentId: 'demo-registration', decisionActive: true,
    semesterExams: [], units: [
      { id: 'u1', title: 'وحدة منتهية', examId: 'published', semester: 1, examListState: 'UNCONFIRMED', bestScore: 0, progression: { open: false } },
      { id: 'u2', title: 'وحدة ناجحة', examId: 'passed', semester: 1, examListState: 'PASSED' },
      { id: 'u3', title: 'مسودة', examId: 'draft', semester: 2, examListState: 'UNPUBLISHED' },
    ],
  } }))
  expect(html).toContain('أفضل علامة معتمدة: 0')
  expect(html).toContain('التحقق من إتاحة الاختبار')
  expect(html).toContain('عرض نتيجة الاختبار')
  // Checking availability/status refreshes the read-only record. It must
  // never link to /exam, whose official endpoint starts an attempt.
  expect(html).not.toContain('href="/exam/published"')
  expect(html).not.toContain('href="/exam/passed"')
  expect(html).not.toContain('href="/exam/draft"')
})

test('only explicit start or resume opens the attempt-creating exam route', async () => {
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { CampusExam } = await import('../../src/components/campus/CampusExam')
  const render = (examSummary?: { detail: string; action?: 'start' | 'resume' | 'appeal' }) =>
    renderToStaticMarkup(createElement(CampusExam, { refresh: () => {}, data: {
      program: { id: 'demo', titleAr: 'برنامج' }, enrollmentId: 'demo-registration', decisionActive: true,
      semesterExams: [], units: [{
        id: 'u1', title: 'وحدة', examId: 'unit-exam', semester: 1,
        examListState: 'UNCONFIRMED', progression: { open: true }, examSummary,
      }],
    } }))
  expect(render()).toContain('التحقق من إتاحة الاختبار')
  expect(render()).not.toContain('href="/exam/unit-exam"')
  expect(render({ detail: 'متاح', action: 'start' })).toContain('معاينة اختبار الوحدة')
  expect(render({ detail: 'متاح', action: 'start' })).toContain('href="/exam/unit-exam"')
  expect(render({ detail: 'بدأت', action: 'resume' })).toContain('متابعة المحاولة')
  expect(render({ detail: 'بدأت', action: 'resume' })).toContain('href="/exam/unit-exam"')
})
