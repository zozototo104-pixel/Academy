/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'
import { parseTranscriptScope } from '../../src/lib/program-scope'
import {
  buildTranscriptRows,
  chunkTranscriptTableRows,
  publicGradebook,
  summarizeTranscriptRows,
  transcriptGradebookPlan,
  selectAssignmentResult,
  selectFinalProgramResult,
  selectFinalUnitResult,
  selectTranscriptAdmission,
  transcriptScopeOutcome,
} from '../../src/lib/transcript-record'

const params = (query: string) => new URLSearchParams(query)

describe('unified transcript parameter contract (JSON and PDF)', () => {
  test('account-wide, program, enrollment, and consistent pair scopes parse', () => {
    expect(parseTranscriptScope(params(''))).toEqual({ kind: 'account' })
    expect(parseTranscriptScope(params('programId=progA'))).toEqual({ kind: 'program', programId: 'progA' })
    expect(parseTranscriptScope(params('enrollmentId=enrA'))).toEqual({ kind: 'enrollment', enrollmentId: 'enrA' })
    expect(parseTranscriptScope(params('programId=progA&enrollmentId=enrA')))
      .toEqual({ kind: 'program-enrollment', programId: 'progA', enrollmentId: 'enrA' })
  })

  test('unsupported, duplicated, empty, or malformed parameters are invalid, never silently ignored', () => {
    expect(parseTranscriptScope(params('studentId=other'))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('programId=progA&programId=progB'))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('enrollmentId=enrA&enrollmentId=enrB'))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('programId='))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('enrollmentId=bad/id'))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('programId=progA&debug=1'))).toEqual({ kind: 'invalid' })
  })
})

describe('scoped not-found is distinct from an account-wide empty record', () => {
  test('another programme/enrollment (zero owner-scoped rows) is not-found; unscoped empty is ok', () => {
    expect(transcriptScopeOutcome({ kind: 'program', programId: 'otherProg' }, 0)).toBe('not-found')
    expect(transcriptScopeOutcome({ kind: 'enrollment', enrollmentId: 'otherEnr' }, 0)).toBe('not-found')
    expect(transcriptScopeOutcome(
      { kind: 'program-enrollment', programId: 'progA', enrollmentId: 'enrOfProgB' }, 0)).toBe('not-found')
    expect(transcriptScopeOutcome({ kind: 'account' }, 0)).toBe('ok')
    expect(transcriptScopeOutcome({ kind: 'program', programId: 'progA' }, 1)).toBe('ok')
  })

  test('enrollment replacement under unique(userId, programId): old id not-found, new id and programme resolve', () => {
    // One row per (userId, programId): replacement swaps the row id, it never
    // creates a second active enrollment for the same programme.
    const rows = new Map<string, { id: string; programId: string }>()
    rows.set('user1:progA', { id: 'enrOld', programId: 'progA' })
    rows.set('user1:progA', { id: 'enrNew', programId: 'progA' })
    const current = [...rows.values()]
    const countFor = (scope: ReturnType<typeof parseTranscriptScope>) => current.filter((row) =>
      scope.kind === 'account' ? true
        : scope.kind === 'program' ? row.programId === scope.programId
        : scope.kind === 'enrollment' ? row.id === scope.enrollmentId
        : scope.kind === 'program-enrollment'
          ? row.id === scope.enrollmentId && row.programId === scope.programId
          : false).length
    expect(current).toHaveLength(1)
    expect(transcriptScopeOutcome(parseTranscriptScope(params('enrollmentId=enrOld')), countFor(parseTranscriptScope(params('enrollmentId=enrOld'))))).toBe('not-found')
    expect(transcriptScopeOutcome(parseTranscriptScope(params('enrollmentId=enrNew')), countFor(parseTranscriptScope(params('enrollmentId=enrNew'))))).toBe('ok')
    expect(transcriptScopeOutcome(parseTranscriptScope(params('programId=progA')), countFor(parseTranscriptScope(params('programId=progA'))))).toBe('ok')
    expect(transcriptScopeOutcome(parseTranscriptScope(params('programId=progA&enrollmentId=enrOld')), countFor(parseTranscriptScope(params('programId=progA&enrollmentId=enrOld'))))).toBe('not-found')
  })
})

describe('final rows mirror the official finality rule; zero stays zero', () => {
  test('semester exam graded zero is a final 0, not null', () => {
    expect(selectFinalProgramResult([
      { status: 'GRADED', score: 0, finalScore: null, passed: false, appealStatus: 'NONE', submittedAt: '2026-01-01' },
    ])).toEqual({ resultStatus: 'final', bestScore: 0, passed: false, date: '2026-01-01' })
  })

  test('pending/review/programme-appeal attempts never supply the displayed score', () => {
    expect(selectFinalProgramResult([
      { status: 'NEEDS_REVIEW', score: 95, finalScore: null, passed: true, appealStatus: 'NONE', submittedAt: '2026-01-02' },
      { status: 'GRADED', score: 40, finalScore: 100, passed: true, appealStatus: 'PENDING', submittedAt: '2026-01-01' },
    ])).toEqual({ resultStatus: 'pending', bestScore: null, passed: false, date: null })
    expect(selectFinalUnitResult([
      { status: 'STARTED', score: 100, passed: true, submittedAt: '2026-01-02' },
    ])).toEqual({ resultStatus: 'pending', bestScore: null, passed: false, date: null })
    // A graded unit attempt with a pending appeal is not final either,
    // the same rule the semester row already applied (seq 845).
    expect(selectFinalUnitResult([
      { status: 'GRADED', score: 100, passed: true, appealStatus: 'PENDING', submittedAt: '2026-01-02' },
    ])).toEqual({ resultStatus: 'pending', bestScore: null, passed: false, date: null })
    expect(selectFinalUnitResult([
      { status: 'GRADED', score: 100, passed: true, appealStatus: 'PENDING', submittedAt: '2026-01-02' },
      { status: 'GRADED', score: 70, passed: true, appealStatus: 'NONE', submittedAt: '2026-01-01' },
    ])).toEqual({ resultStatus: 'final', bestScore: 70, passed: true, date: '2026-01-01' })
    expect(selectFinalUnitResult([])).toEqual({ resultStatus: 'none', bestScore: null, passed: false, date: null })
  })

  test('best final wins; a null-score graded attempt cannot hide a scored one', () => {
    expect(selectFinalUnitResult([
      { status: 'GRADED', score: null, passed: null, submittedAt: '2026-01-03' },
      { status: 'GRADED', score: 0, passed: false, submittedAt: '2026-01-01' },
      { status: 'GRADED', score: 70, passed: true, submittedAt: '2026-01-02' },
    ])).toEqual({ resultStatus: 'final', bestScore: 70, passed: true, date: '2026-01-02' })
  })

  test('assignment score counts only when GRADED; graded zero stays zero', () => {
    expect(selectAssignmentResult({ status: 'SUBMITTED', score: 10, submittedAt: '2026-01-01', gradedAt: null }, 10))
      .toEqual({ resultStatus: 'pending', bestScore: null, passed: false, date: '2026-01-01' })
    expect(selectAssignmentResult({ status: 'GRADED', score: 0, submittedAt: '2026-01-01', gradedAt: '2026-01-02' }, 10))
      .toEqual({ resultStatus: 'final', bestScore: 0, passed: false, date: '2026-01-02' })
    expect(selectAssignmentResult(undefined, 10))
      .toEqual({ resultStatus: 'none', bestScore: null, passed: false, date: null })
  })
})

describe('admission binding without an enrollment foreign key', () => {
  const admission = (id: string, approvedAt: string | null) => ({ id, approvedAt })
  test('single admission, or the single approved one among newer applications, binds', () => {
    expect(selectTranscriptAdmission([admission('a1', null)])).toEqual({ admission: admission('a1', null), ambiguous: false })
    expect(selectTranscriptAdmission([admission('newerUnapproved', null), admission('approved', '2025-09-01')]))
      .toEqual({ admission: admission('approved', '2025-09-01'), ambiguous: false })
    expect(selectTranscriptAdmission([])).toEqual({ admission: null, ambiguous: false })
  })
  test('two approved (or two unapproved) admissions are declared ambiguous, never latest-wins', () => {
    expect(selectTranscriptAdmission([admission('a2', '2026-01-01'), admission('a1', '2025-09-01')]))
      .toEqual({ admission: null, ambiguous: true })
    expect(selectTranscriptAdmission([admission('a2', null), admission('a1', null)]))
      .toEqual({ admission: null, ambiguous: true })
  })
})

describe('raw gradebook is not republished when the official grade is unavailable', () => {
  test('unavailable hides the raw calculator payload; other states keep the legacy field', () => {
    const raw = { score: Number.NaN, components: [{ key: 'x', score: 88 }] }
    expect(publicGradebook('unavailable', raw)).toBeNull()
    expect(publicGradebook('pending', { score: null })).toEqual({ score: null })
    expect(publicGradebook('recorded', { score: 80 })).toEqual({ score: 80 })
  })
})

describe('one final row set for JSON and PDF (seq 834)', () => {
  // Stand-in for the engine's rawProgramAttemptScore: raw score before the
  // coursework cap, a reviewed appeal's finalScore wins. The routes pass
  // the real exported function; this proves the row consumes the resolver
  // instead of the capped stored finalScore.
  const engineRawScore = (a: any) =>
    a.appealStatus === 'REVIEWED' && typeof a.finalScore === 'number' ? a.finalScore
      : JSON.parse(a.feedback || '{}').rawScoreBeforeCourseworkCap ?? a.finalScore ?? a.score

  const fixture = () => buildTranscriptRows({
    unitExams: Array.from({ length: 13 }, (_, i) => ({
      title: `unit-${i + 1}`, passScore: 60, unit: { order: i + 1, title: `part-${i + 1}` },
      attempts: [{ status: 'GRADED', score: 80, passed: true, submittedAt: '2026-01-01' }],
    })),
    programExams: [{
      title: 'semester-1', passScore: 60, semester: 1,
      attempts: [{
        status: 'GRADED', score: 50, finalScore: 50, passed: false, appealStatus: 'NONE',
        feedback: JSON.stringify({ rawScoreBeforeCourseworkCap: 90 }),
        submittedAt: '2026-01-02', createdAt: '2026-01-02',
      }],
    }],
    assignments: [{
      title: 'assignment-1', points: 10, semester: 1,
      submissions: [{ status: 'GRADED', score: 7, submittedAt: '2026-01-03', gradedAt: '2026-01-04' }],
    }],
    programAttemptScore: engineRawScore,
  })

  test('assignment is one row in the set and counted once in the summary', () => {
    const rows = fixture()
    expect(rows).toHaveLength(15)
    expect(rows.filter((r) => r.kind === 'ASSIGNMENT')).toHaveLength(1)
    // 13*80 + 90 (raw semester) + 70 (assignment) over 15 rows, once each.
    expect(summarizeTranscriptRows(rows))
      .toEqual({ totalExams: 15, passedExams: 14, averageScore: 80 })
  })

  test('semester row score is the engine raw score, labelled, not the capped stored score', () => {
    const semester = fixture().find((r) => r.kind === 'SEMESTER')!
    expect(semester.bestScore).toBe(90)
    expect(semester.scoreBasis).toBe('raw-program-attempt-score')
    expect(selectFinalProgramResult([{
      status: 'GRADED', score: 40, finalScore: 85, passed: true, appealStatus: 'REVIEWED',
      feedback: JSON.stringify({ rawScoreBeforeCourseworkCap: 90 }), submittedAt: '2026-01-02',
    }], engineRawScore).bestScore).toBe(85)
  })

  test('more than 14 rows chunk into continuation tables with no row lost or repeated', () => {
    const rows = fixture()
    const chunks = chunkTranscriptTableRows(rows, 14)
    expect(chunks.map((c) => c.length)).toEqual([14, 1])
    expect(chunks.flat()).toEqual(rows)
    expect(chunkTranscriptTableRows([], 14)).toEqual([])
  })
})

describe('ambiguous admission blocks grade inference (seq 834)', () => {
  test('ambiguous binding never yields a calculate plan, widened or otherwise', () => {
    expect(transcriptGradebookPlan({ ambiguous: true, admissionId: null }))
      .toEqual({ kind: 'blocked', reason: 'admission-ambiguous' })
    expect(transcriptGradebookPlan({ ambiguous: true, admissionId: 'someAdmission' }))
      .toEqual({ kind: 'blocked', reason: 'admission-ambiguous' })
  })
  test('bound admission calculates with its id; no admission at all stays explicit null', () => {
    expect(transcriptGradebookPlan({ ambiguous: false, admissionId: 'adm1' }))
      .toEqual({ kind: 'calculate', admissionId: 'adm1' })
    expect(transcriptGradebookPlan({ ambiguous: false, admissionId: null }))
      .toEqual({ kind: 'calculate', admissionId: null })
  })
  test('a caller adding a tracking parameter is invalid, never silently widened', () => {
    expect(parseTranscriptScope(params('programId=progA&utm_source=share'))).toEqual({ kind: 'invalid' })
    expect(parseTranscriptScope(params('enrollmentId=enrA&download=1'))).toEqual({ kind: 'invalid' })
  })
})


test('comprehensive exam row is not mislabeled as semester one and its score basis is explicit',()=>{
 const rows=buildTranscriptRows({unitExams:[],assignments:[],programExams:[{title:'QA comprehensive',semester:3,passScore:60,attempts:[{status:'GRADED',score:50,passed:false}]}],programAttemptScore:()=>90})
 expect(rows[0].part).toContain('الامتحان الشامل')
 expect(rows[0].part).toContain('الدرجة الخام')
 expect(rows[0].part).not.toContain('الأول')
 expect(rows[0].bestScore).toBe(90)
 expect(rows[0].passed).toBe(false)
})
