import { describe, test } from 'bun:test'
import assert from 'node:assert/strict'
import { academicSemesterReport } from '../../src/lib/learning-academic-monitor'
import { buildLearningMonitorDigest } from '../../src/lib/learning-monitor-report'

type Source = Parameters<typeof academicSemesterReport>[1]
const base: Source = { books: [], exams: [], units: [], assignments: [], materials: [], progressiveMaterials: true }
const book = { id: 'private-book-id', title: 'private-book-title', semester: null, linkReadStatus: null, hasStoredText: true, knowledgeItems: 2, pages: { total: 7, processed: 7, failedOrPartial: 0 } }
const unit = { id: 'unit', title: 'Private Unit', semester: 1, status: 'APPROVED', objectives: '["قارن بين المفهومين"]', exam: { id: 'ue', status: 'READY', questionCount: 2, needsReview: false } }
const exam = { id: 'exam', title: 'Private Exam', semester: 1, status: 'READY', questionCount: 5, publishedQuestions: 5, pendingQuestions: 0, publicationChecksMet: true, createdAt: new Date('2026-03-01') }
const assignment = { id: 'a', title: 'Private Assignment', semester: 1, status: 'PUBLISHED', weight: 10, points: 10, hasRubric: true }

function snapshot(input: Source, n = 1, rechecks: Record<string, number> = {}, questionGeneration: Record<string, number> = {}) {
  return buildLearningMonitorDigest({
    semesters: Array.from({ length: n }, (_, i) => academicSemesterReport(i + 1, input)), rechecks, questionGeneration,
  })
}

describe('sanitized academic monitor digest', () => {
  test('healthy resources and future/not-overdue progressive delivery are not blockers', () => {
    const d = snapshot({ ...base, books: [book], units: [unit], exams: [exam], assignments: [assignment], materials: [
      { id: 'm', semester: 2, status: 'EXPECTED', sourcePresent: false, overdue: false },
      { id: 'r', semester: 1, status: 'RECEIVED', sourcePresent: true, overdue: false },
    ] }, 2)
    assert(Object.values(d.blockers).every(n => n === 0))
    assert.equal(d.observations.expectedNotOverdueMaterials, 1)
    assert.equal(d.observations.materialsAwaitingConfirmation, 1)
    assert.equal(d.observations.booksWithoutPageLedger, 0)
    assert.match(d.summary, /لم تظهر عوائق مؤكدة/)
    // Future supply alone is not an alarm even if the program has no books yet.
    const deferred = snapshot({ ...base, materials: [{ id: 'm', semester: 1, status: 'EXPECTED', sourcePresent: false, overdue: false }] })
    assert.equal(deferred.observations.expectedNotOverdueMaterials, 1)
    assert(Object.values(deferred.blockers).every(n => n === 0))
  })

  test('counts confirmed conditions without doubling program-wide books; unknown ledger is separate', () => {
    const d = snapshot({ ...base, books: [
      { ...book, pages: { total: 7, processed: 7, failedOrPartial: 1 } },
      { ...book, id: 'in-progress', pages: { total: 7, processed: 4, failedOrPartial: 0 } },
      { ...book, id: 'no-job', pages: null, hasStoredText: false },
    ], materials: [
      { id: 'late', semester: 2, status: 'EXPECTED', sourcePresent: false, overdue: true },
    ], units: [{ ...unit, objectives: null, exam: { ...unit.exam, needsReview: true } }],
    exams: [{ ...exam, publicationChecksMet: false, pendingQuestions: 1 }],
    assignments: [{ ...assignment, hasRubric: false }, { ...assignment, id: 'draft', status: 'DRAFT', hasRubric: false }] }, 2)
    assert.deepEqual(d.blockers, {
      partialBooks: 2, overdueMaterials: 1, approvedUnitsMissingObjectives: 1, readyUnitExamsNeedingReview: 1,
      readySemesterExamsNeedingReview: 1, publishedAssignmentsMissingRubric: 1,
    })
    assert.equal(d.observations.booksWithoutPageLedger, 1)
    assert.equal(d.observations.booksWithoutAnalysisEvidence, 1)
    assert.match(d.summary, /بلا سجل صفحات/)
  })

  test('does not classify a designated draft as defective or revive an old draft', () => {
    const d = snapshot({ ...base, exams: [
      { ...exam, status: 'DRAFT', publicationChecksMet: false },
      { ...exam, id: 'old', createdAt: new Date('2025-03-01'), status: 'REVIEW', publicationChecksMet: false },
    ] })
    assert.equal(d.observations.designatedSemesterExamsNotReady, 1)
    assert.equal(d.blockers.readySemesterExamsNeedingReview, 0)
  })

  test('historical task states do not infer provider availability or approved questions', () => {
    const d = snapshot(base, 1, { PENDING: 2, RUNNING: 1, FAILED: 3, SKIPPED: 4, DONE: 5 }, { PAUSED: 6, COMPLETED: 2 })
    assert.deepEqual(d.verification, { pending: 2, running: 1, failed: 3, skipped: 4, done: 5, providerAvailability: 'NOT_MEASURED' })
    assert.equal(d.generation.paused, 6)
    assert.equal(snapshot(base).verification.providerAvailability, 'NOT_MEASURED')
    assert.match(d.summary, /معلقة: 2/)
    assert.match(d.summary, /وتُخطيت: 4/)
  })

  test('no identity, raw course material, exam content or arbitrary status keys enter persisted data', () => {
    const raw = academicSemesterReport(1, { ...base, books: [book], units: [unit], exams: [exam], assignments: [assignment] })
    const seeded = {
      semesters: [{ ...raw, studentName: 'DO-NOT-PERSIST', questionText: 'secret-question', providerToken: 'secret-token' }],
      rechecks: { 'secret-status': 1 }, questionGeneration: { 'secret-workflow': 2 },
    }
    const d = buildLearningMonitorDigest(seeded)
    for (const secret of [book.id, book.title, unit.title, exam.title, assignment.title, 'DO-NOT-PERSIST', 'secret-', 'questionText', 'studentName', 'providerToken']) {
      assert(!JSON.stringify(d).includes(secret), secret)
    }
    assert.deepEqual(Object.keys(d).sort(), ['blockers', 'generation', 'observations', 'schemaVersion', 'summary', 'verification'])
    assert.deepEqual(JSON.parse(JSON.stringify(d)), d)
  })
})
