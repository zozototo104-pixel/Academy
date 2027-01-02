// Read-only truth of the defence decision on the bound submission's
// latest proven session. Two official layers govern, and only together:
// the session's DefenseOutcomeDecision rows (phase and kind only, never
// the administrative reason, student instructions, or any score) and
// ThesisSubmission status plus passed. A pending kind survives the
// student resubmitting the revised file: only a RESOLUTION row settles
// it, so CONDITIONAL_PASS and REVISION_REQUIRED hold in both
// FINAL_NEEDS_REVISION and the resubmitted SUBMITTED stage. A reopened
// failure claims the reopening kind alone, never the earlier result.
// Only the latest session is read, so a decision from an earlier attempt
// is never carried onto a newer session, and the reader filters the
// decision rows by the session relation matching this admission, so a
// foreign session's phase/kind is never read at all. Managed-session
// decisions are attributed only on a COMPLETED session:
// approvedHumanOutcomeScore requires a completed session before any
// decision row can be written, so a row beside any other state, and a
// final submission state beside a latest session that never completed,
// are conflicting traces and claim nothing; a final trace that disagrees
// with the official submission status/passed likewise announces no pass.
// phase and kind are free text in the schema, so only the closed
// combinations the official writers produce are accepted; any conflict,
// duplicate, unknown combination, or a session not bound to this
// admission is UNKNOWN and claims nothing. A historical final with no
// decision row is governed by status and passed alone, and
// RESULT_APPROVED with passed null is UNDETERMINED, never a failure.
// NONE means only that no decision is recorded for the current attempt;
// it never denies a decision on an earlier attempt. Nothing here proves
// a notice was received, a certificate was issued, or any right to act.
export type CampusDefenseDecisionFact = {
  state: 'CONDITIONAL_PASS' | 'REVISION_REQUIRED' | 'REDEFENSE_REQUIRED'
    | 'PASSED' | 'NOT_PASSED' | 'UNDETERMINED' | 'NONE' | 'UNKNOWN'
}

const pendingKinds = ['CONDITIONAL_PASS', 'REVISION_REQUIRED', 'REDEFENSE_REQUIRED'] as const
type PendingKind = typeof pendingKinds[number]

export function campusDefenseDecisionFact(
  submission: { status: string; passed: boolean | null },
  session: {
    state: string
    admissionId: string | null
    outcomeDecisions: readonly { phase: string; kind: string }[]
  } | null,
  admissionId: string,
): CampusDefenseDecisionFact {
  const unknown: CampusDefenseDecisionFact = { state: 'UNKNOWN' }
  if (session && session.admissionId !== admissionId) return unknown
  const rows = session?.outcomeDecisions ?? []
  // No decision row is attributed to a session that never completed,
  // and a final submission state beside such a latest session is a
  // conflicting trace, not an announced result.
  if (session && session.state !== 'COMPLETED' &&
      (rows.length > 0 || submission.status === 'RESULT_APPROVED'))
    return unknown
  const byPhase = new Map<string, string>()
  for (const row of rows) {
    if (!['DECISION', 'REOPEN', 'RESOLUTION'].includes(row.phase)) return unknown
    if (byPhase.has(row.phase)) return unknown
    byPhase.set(row.phase, row.kind)
  }
  const decision = byPhase.get('DECISION')
  const reopen = byPhase.get('REOPEN')
  const resolution = byPhase.get('RESOLUTION')
  const { status, passed } = submission

  if (resolution !== undefined) {
    // The only resolution readable on the latest session is a confirmed
    // conditional pass. REDEFENSE_SCHEDULED creates a newer session,
    // which then becomes the latest and carries no rows; finding it here
    // is a conflict, not a claim about the earlier attempt.
    if (resolution !== 'PASSED' || reopen !== undefined ||
        decision !== 'CONDITIONAL_PASS' ||
        status !== 'RESULT_APPROVED' || passed !== true) return unknown
    return { state: 'PASSED' }
  }
  if (reopen !== undefined) {
    if (decision !== 'NOT_PASSED' ||
        !['REVISION_REQUIRED', 'REDEFENSE_REQUIRED'].includes(reopen)) return unknown
    return pendingFact(reopen as PendingKind, status, passed) ?? unknown
  }
  if (decision !== undefined) {
    if (pendingKinds.includes(decision as PendingKind))
      return pendingFact(decision as PendingKind, status, passed) ?? unknown
    if (decision === 'PASSED' && status === 'RESULT_APPROVED' && passed === true)
      return { state: 'PASSED' }
    if (decision === 'NOT_PASSED' && status === 'RESULT_APPROVED' && passed === false)
      return { state: 'NOT_PASSED' }
    return unknown
  }
  // No decision row on the latest proven session (or no session at all):
  // status and passed alone govern a historical final, and a revision
  // stage without a row does not prove which pending kind it is.
  if (status === 'RESULT_APPROVED')
    return { state: passed === null ? 'UNDETERMINED' : passed ? 'PASSED' : 'NOT_PASSED' }
  if (passed !== null || status === 'FINAL_NEEDS_REVISION') return unknown
  return { state: 'NONE' }
}

function pendingFact(
  kind: PendingKind, status: string, passed: boolean | null,
): CampusDefenseDecisionFact | null {
  if (passed !== null) return null
  // DECIDE and REOPEN write FINAL_NEEDS_REVISION for the kinds that need
  // a revised file and SUBMITTED for a plain redefence; resubmitting the
  // revised file moves the stage to SUBMITTED while the decision still
  // awaits its resolution, so both stages keep the pending kind.
  const stages = kind === 'REDEFENSE_REQUIRED'
    ? ['SUBMITTED'] : ['FINAL_NEEDS_REVISION', 'SUBMITTED']
  return stages.includes(status) ? { state: kind } : null
}

export function describeCampusDefenseDecision(
  decision: CampusDefenseDecisionFact | undefined,
): string {
  if (!decision) return ''
  switch (decision.state) {
    case 'CONDITIONAL_PASS':
      return '؛ قرار المناقشة المسجل اجتياز مشروط بإقرار التعديلات، ' +
        'ولم تُعتمد نتيجة نهائية بعد'
    case 'REVISION_REQUIRED':
      return '؛ قرار المناقشة المسجل تعديلات جوهرية ثم إعادة المناقشة، ' +
        'ولم تُعتمد نتيجة نهائية بعد'
    case 'REDEFENSE_REQUIRED':
      return '؛ قرار المناقشة المسجل إعادة المناقشة، ولم تُعتمد نتيجة نهائية بعد'
    case 'PASSED':
      return '؛ اجتاز الطالب المناقشة بحسب النتيجة المعتمدة في السجل الرسمي، ' +
        'وهذا لا يعني إصدار الشهادة'
    case 'NOT_PASSED':
      return '؛ لم يجتز الطالب المناقشة بحسب النتيجة المعتمدة في السجل الرسمي'
    case 'UNDETERMINED':
      return '؛ نتيجة المناقشة معتمدة في السجل لكن اجتيازها غير محدد فيه، ' +
        'فلا أسمّيه اجتيازًا ولا عدم اجتياز'
    case 'NONE':
      return '؛ لا يوجد قرار مناقشة مسجل للمحاولة الحالية في السجل الرسمي، ' +
        'وهذا لا ينفي قرارًا في محاولة سابقة'
    case 'UNKNOWN':
      return '؛ قرار المناقشة غير متحقق منه هنا، فلا أسمّيه ولا أخمّنه'
  }
}
