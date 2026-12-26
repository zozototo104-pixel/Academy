import type {TranscriptScope} from './program-scope'
/** Pure presentation rules shared by the JSON transcript and its PDF.
 *
 * These helpers never calculate the official grade: calculateFinalGrade and
 * transcriptGrade stay authoritative and unchanged. They only decide which
 * already-recorded attempt a transcript row may display, mirroring the
 * finality rule the grade engine documents (GRADED only; a programme-exam
 * attempt with a pending appeal is not final), so a row, the PDF and the
 * official grade cannot present three different results for one exam. */

export type TranscriptResultStatus = 'final' | 'pending' | 'none'

export type TranscriptRowResult = {
  resultStatus: TranscriptResultStatus
  bestScore: number | null
  passed: boolean
  date: Date | string | null
}

const NO_RESULT: TranscriptRowResult = { resultStatus: 'none', bestScore: null, passed: false, date: null }
const PENDING_RESULT: TranscriptRowResult = { resultStatus: 'pending', bestScore: null, passed: false, date: null }

function finiteScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function bestFinal(
  candidates: readonly { score: number; passed?: boolean | null; date?: Date | string | null }[],
  hasAttempt: boolean,
): TranscriptRowResult {
  if (!candidates.length) return hasAttempt ? PENDING_RESULT : NO_RESULT
  let best = candidates[0]
  for (const candidate of candidates) {
    const time = candidate.date ? new Date(candidate.date).getTime() || 0 : 0
    const bestTime = best.date ? new Date(best.date).getTime() || 0 : 0
    if (candidate.score > best.score || (candidate.score === best.score && time > bestTime)) best = candidate
  }
  // A graded zero is a final result: it must survive as 0, never collapse
  // to the null that means "no final result yet".
  return { resultStatus: 'final', bestScore: best.score, passed: best.passed === true, date: best.date ?? null }
}

export function selectFinalUnitResult(attempts: readonly {
  status?: string | null
  score?: number | null
  passed?: boolean | null
  appealStatus?: string | null
  submittedAt?: Date | string | null
}[]): TranscriptRowResult {
  return bestFinal(
    attempts
      // Same finality rule as the semester row: a graded unit attempt
      // with a pending appeal is not final, so its score is neither
      // displayed as final nor counted in the summary.
      .filter((a) => a.status === 'GRADED' && a.appealStatus !== 'PENDING' && finiteScore(a.score))
      .map((a) => ({ score: a.score as number, passed: a.passed, date: a.submittedAt ?? null })),
    attempts.length > 0,
  )
}

export type ProgramAttemptScoreResolver = (attempt: {
  score: number | null
  finalScore?: number | null
  appealStatus?: string | null
  feedback?: string | null
  answers?: readonly { points: number | null; maxPoints: number | null }[]
}) => number | null

export function selectFinalProgramResult(
  attempts: readonly {
    status?: string | null
    score?: number | null
    finalScore?: number | null
    passed?: boolean | null
    appealStatus?: string | null
    feedback?: string | null
    answers?: readonly { points: number | null; maxPoints: number | null }[]
    submittedAt?: Date | string | null
    createdAt?: Date | string | null
  }[],
  // The routes pass the grade engine's own rawProgramAttemptScore, so the
  // displayed semester row is the exact value the engine averages (raw,
  // before any coursework cap; a reviewed appeal's finalScore). It is NOT
  // the programme's official final grade. The default only preserves the
  // legacy stored-score reading for callers without the engine resolver.
  scoreOf: ProgramAttemptScoreResolver = (a) =>
    finiteScore(a.finalScore) ? a.finalScore : a.score,
): TranscriptRowResult {
  return bestFinal(
    attempts
      .filter((a) => a.status === 'GRADED' && a.appealStatus !== 'PENDING')
      .map((a) => ({
        score: scoreOf({ ...a, score: a.score ?? null }),
        passed: a.passed,
        date: a.submittedAt ?? a.createdAt ?? null,
      }))
      .filter((a): a is { score: number; passed: boolean | null | undefined; date: Date | string | null } =>
        finiteScore(a.score)),
    attempts.length > 0,
  )
}

export function selectAssignmentResult(
  submission: {
    status?: string | null
    score?: number | null
    submittedAt?: Date | string | null
    gradedAt?: Date | string | null
  } | null | undefined,
  points: number,
): TranscriptRowResult {
  if (!submission) return NO_RESULT
  if (submission.status !== 'GRADED' || !finiteScore(submission.score) || !(points > 0)) {
    return { ...PENDING_RESULT, date: submission.submittedAt ?? null }
  }
  const pct = Math.round((submission.score / points) * 100)
  return {
    resultStatus: 'final',
    bestScore: pct,
    passed: pct >= 60,
    date: submission.gradedAt ?? submission.submittedAt ?? null,
  }
}

/** AdmissionApplication has no enrollment foreign key, so an enrollment can
 * only be bound to an admission by owner + programme. One admission binds;
 * among several, the single approved one (approvedAt set) binds, so a newer
 * unapproved application cannot replace the admission that created the
 * enrollment. Anything else is declared ambiguous instead of latest-wins:
 * presenting another application's reference/supervisor, or feeding its id
 * to the grade calculator, would state as fact what the data cannot prove. */
export function selectTranscriptAdmission<T extends { approvedAt?: Date | string | null }>(
  admissions: readonly T[],
): { admission: T | null; ambiguous: boolean } {
  if (!admissions.length) return { admission: null, ambiguous: false }
  if (admissions.length === 1) return { admission: admissions[0], ambiguous: false }
  const approved = admissions.filter((a) => a.approvedAt != null)
  if (approved.length === 1) return { admission: approved[0], ambiguous: false }
  return { admission: null, ambiguous: true }
}

/** A scoped request that matches no owner-scoped enrollment is not-found
 * (another programme/enrollment, or a replaced enrollment id). Only an
 * unscoped account-wide request may legitimately be empty. */
export function transcriptScopeOutcome(
  scope: TranscriptScope,
  enrollmentCount: number,
): 'ok' | 'not-found' {
  return scope.kind !== 'account' && enrollmentCount === 0 ? 'not-found' : 'ok'
}

/** The raw calculator payload stays available to legacy consumers only while
 * the official presentation is not unavailable. Republishing it beside an
 * unavailable grade would let a parallel summary contradict the official
 * status (and JSON turns its NaN/Infinity into a misleading null). Current
 * in-repo consumers read gradeStatus/finalScore via transcriptGradeFromRecord
 * and only fall back to gradebook for legacy payloads without gradeStatus. */
export function publicGradebook<T>(gradeStatus: string, gradebook: T): T | null {
  return gradeStatus === 'unavailable' ? null : gradebook
}

/** One row set for the JSON transcript and its PDF, built once from the
 * same queries: unit exams, semester exams and assignments, one best-final
 * row each. An assignment appears exactly once in both presentations and
 * once in the summary; the semester row carries the engine's raw attempt
 * score, so coursework is not counted again inside a capped exam score. */
export type TranscriptRow = TranscriptRowResult & {
  kind: 'UNIT' | 'SEMESTER' | 'ASSIGNMENT'
  title: string
  part: string
  passScore: number
  scoreBasis: 'best-final-attempt' | 'raw-program-attempt-score' | 'assignment-percent'
}

export function buildTranscriptRows(input: {
  unitExams: readonly {
    title: string; passScore: number
    unit: { order: number; title: string }
    attempts: Parameters<typeof selectFinalUnitResult>[0]
  }[]
  programExams: readonly {
    title: string; passScore: number; semester: number
    attempts: Parameters<typeof selectFinalProgramResult>[0]
  }[]
  assignments: readonly {
    title: string; points: number; semester: number
    submissions: readonly (Parameters<typeof selectAssignmentResult>[0])[]
  }[]
  programAttemptScore: ProgramAttemptScoreResolver
}): TranscriptRow[] {
  const semesterPart = (semester: number) => {
    const label=semester===1?'الفصل الدراسي الأول':semester===2?'الفصل الدراسي الثاني':semester===3?'الامتحان الشامل':'فصل مسجل ('+semester+')'
    return label+' · الدرجة الخام قبل سقف أعمال الفصل'
  }
  return [
    ...[...input.unitExams]
      .sort((a, b) => a.unit.order - b.unit.order)
      .map((ex): TranscriptRow => ({
        kind: 'UNIT', title: ex.title, part: ex.unit.title, passScore: ex.passScore,
        scoreBasis: 'best-final-attempt', ...selectFinalUnitResult(ex.attempts),
      })),
    ...[...input.programExams]
      .sort((a, b) => a.semester - b.semester)
      .map((ex): TranscriptRow => ({
        kind: 'SEMESTER', title: ex.title, part: semesterPart(ex.semester),
        passScore: ex.passScore, scoreBasis: 'raw-program-attempt-score',
        ...selectFinalProgramResult(ex.attempts, input.programAttemptScore),
      })),
    ...input.assignments.map((a): TranscriptRow => ({
      kind: 'ASSIGNMENT', title: a.title,
      part: `واجب الفصل ${a.semester === 2 ? 'الثاني' : a.semester === 3 ? 'المشروع/البحث' : 'الأول'}`,
      passScore: 60, scoreBasis: 'assignment-percent',
      ...selectAssignmentResult(a.submissions[0], a.points),
    })),
  ]
}

/** The single summary both presentations print, over exactly the rows
 * above: every row once in the denominator, passed final rows, and the
 * mean of final best scores. Never the official programme grade. */
export function summarizeTranscriptRows(rows: readonly TranscriptRowResult[]) {
  const scores = rows
    .map((r) => r.bestScore)
    .filter((score): score is number => typeof score === 'number')
  return {
    totalExams: rows.length,
    passedExams: rows.filter((r) => r.passed).length,
    averageScore: scores.length
      ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
      : null,
  }
}

/** Split PDF table rows into page-sized tables instead of slicing them:
 * the renderer caps each table at maxRows, so chunking at that size keeps
 * every row printable across additional tables/pages — no silent cut. */
export function chunkTranscriptTableRows<T>(rows: readonly T[], maxRows = 14): T[][] {
  const size = Math.max(1, Math.floor(maxRows) || 14)
  const chunks: T[][] = []
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size))
  return chunks
}

/** Admission-dependent grade inference needs a proven admission binding.
 * When the binding is ambiguous the calculator must not run at all:
 * passing admissionId=null would widen its thesis lookup to any admission
 * of the programme, i.e. silently pick another admission's record. The
 * caller presents gradeStatus unavailable (a stored historical score on a
 * COMPLETED enrollment is enrollment-bound and may still show). A null
 * admissionId reaches the calculator only when no non-rejected admission
 * exists for the programme at all. */
export function transcriptGradebookPlan(input: {
  ambiguous: boolean
  admissionId: string | null | undefined
}):
  | { kind: 'calculate'; admissionId: string | null }
  | { kind: 'blocked'; reason: 'admission-ambiguous' } {
  if (input.ambiguous) return { kind: 'blocked', reason: 'admission-ambiguous' }
  return { kind: 'calculate', admissionId: input.admissionId ?? null }
}
