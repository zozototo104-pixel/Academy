import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  HumanWaitingRecoveryPanel,
  humanWaitingIssueMessage,
  humanWaitingUnknownOutcome,
  parseHumanWaitingDryRun,
  parseHumanWaitingError,
  parseHumanWaitingExecute,
} from '../../src/components/aact/HumanWaitingRecoveryPanel'

// seq2188/2189 panel blockers: target+FK+eligible binding, confirmed
// result only, no success on eligible=false / wrong FK / broken JSON,
// stale preview cleared, inputs locked, double-submit blocked.

const dryOk = {
  ok: true,
  dryRun: true,
  eligible: true,
  issues: [],
  admissionId: 'adm-1',
  enrollmentId: 'enr-1',
  admissionEnrollmentLink: null,
  paymentIdsPreserved: ['pay-1'],
  semesterStatesPreserved: [{ id: 's1' }],
  semesterDecisionsPreserved: [],
  enrollmentStatus: 'ACTIVE',
  alreadyWaiting: false,
  actualCompleted: false,
}

test('dry-run binds target, enrollment and FK link', () => {
  expect(parseHumanWaitingDryRun(dryOk, 'adm-1')?.enrollmentId).toBe('enr-1')
  expect(parseHumanWaitingDryRun({ ...dryOk, admissionEnrollmentLink: 'adm-1' }, 'adm-1')).not.toBeNull()
  // Wrong target, wrong FK while eligible, eligible with issues: untrusted.
  expect(parseHumanWaitingDryRun(dryOk, 'adm-2')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, admissionEnrollmentLink: 'adm-other' }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, issues: ['X'] }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, enrollmentId: '' }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, ok: false }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, dryRun: false }, 'adm-1')).toBeNull()
})

test('dry-run broken or partial shapes are rejected, never rendered as success', () => {
  for (const bad of [null, undefined, {}, 'ok', [], { ...dryOk, issues: undefined },
    { ...dryOk, paymentIdsPreserved: [1] }, { ...dryOk, eligible: 'yes' },
    { ...dryOk, alreadyWaiting: undefined }, { ...dryOk, enrollmentStatus: undefined }]) {
    expect(parseHumanWaitingDryRun(bad, 'adm-1')).toBeNull()
  }
})

test('eligible=false preview is displayable but bound and FK-checked', () => {
  const blocked = { ...dryOk, eligible: false, issues: ['ENROLLMENT_LINKED_TO_OTHER_ADMISSION'], admissionEnrollmentLink: 'adm-other' }
  const parsed = parseHumanWaitingDryRun(blocked, 'adm-1')
  expect(parsed?.eligible).toBe(false)
  expect(parsed?.issues).toEqual(['ENROLLMENT_LINKED_TO_OTHER_ADMISSION'])
})

test('raw waiting is partial until actualCompleted proves eligible+FK+target', () => {
  const partial = { ...dryOk, alreadyWaiting: true, enrollmentStatus: 'WAITING_HUMAN_COHORT', admissionEnrollmentLink: null }
  const parsedPartial = parseHumanWaitingDryRun(partial, 'adm-1')
  expect(parsedPartial?.alreadyWaiting).toBe(true)
  expect(parsedPartial?.actualCompleted).toBe(false)
  const completed = { ...partial, actualCompleted: true, admissionEnrollmentLink: 'adm-1' }
  expect(parseHumanWaitingDryRun(completed, 'adm-1')?.actualCompleted).toBe(true)
  expect(parseHumanWaitingDryRun({ ...completed, admissionEnrollmentLink: null }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...completed, eligible: false, issues: ['X'] }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...partial, enrollmentStatus: 'ACTIVE' }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, enrollmentStatus: 'WAITING_HUMAN_COHORT' }, 'adm-1')).toBeNull()
  expect(parseHumanWaitingDryRun({ ...dryOk, actualCompleted: undefined }, 'adm-1')).toBeNull()
})

test('execute success requires same admission, same enrollment, boolean result', () => {
  const ok = { ok: true, alreadyRecovered: false, enrollmentId: 'enr-1', admissionId: 'adm-1' }
  expect(parseHumanWaitingExecute(ok, 'adm-1', 'enr-1')).toEqual({ alreadyRecovered: false })
  expect(parseHumanWaitingExecute({ ...ok, alreadyRecovered: true }, 'adm-1', 'enr-1')).toEqual({ alreadyRecovered: true })
  // eligible=false, dry-run shape, wrong FK/target/enrollment, broken body.
  expect(parseHumanWaitingExecute({ ...ok, eligible: false }, 'adm-1', 'enr-1')).toBeNull()
  expect(parseHumanWaitingExecute({ ...dryOk }, 'adm-1', 'enr-1')).toBeNull()
  expect(parseHumanWaitingExecute({ ...ok, admissionId: 'adm-2' }, 'adm-1', 'enr-1')).toBeNull()
  expect(parseHumanWaitingExecute({ ...ok, enrollmentId: 'enr-2' }, 'adm-1', 'enr-1')).toBeNull()
  expect(parseHumanWaitingExecute(ok, 'adm-1', '')).toBeNull()
  for (const bad of [null, {}, { ok: true }, { ...ok, alreadyRecovered: 'yes' }]) {
    expect(parseHumanWaitingExecute(bad, 'adm-1', 'enr-1')).toBeNull()
  }
})

test('only a parseable error body is a definitive refusal', () => {
  expect(parseHumanWaitingError({ error: 'لا يمكن', issues: ['X'] })).toEqual({ error: 'لا يمكن', issues: ['X'] })
  expect(parseHumanWaitingError({ error: 'لا يمكن' })).toEqual({ error: 'لا يمكن', issues: [] })
  for (const bad of [null, {}, { error: 5 }, { error: 'x', issues: [1] }, '<html>502</html>']) {
    expect(parseHumanWaitingError(bad)).toBeNull()
  }
})

test('panel starts with execute disabled and no stale preview', () => {
  const html = renderToStaticMarkup(<HumanWaitingRecoveryPanel />)
  expect(html).toContain('تنفيذ الإرجاع للانتظار')
  expect(html.match(/disabled=""/g)?.length).toBe(2)
  expect(html).not.toContain('لا موانع')
})

test('panel wiring: inputs lock while busy, double-submit guard, state cleared at start', () => {
  const source = readFileSync(
    new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  // All three inputs (admission, reason, confirmation) lock in flight.
  expect(source.match(/disabled=\{busy\}/g)?.length).toBe(3)
  // Synchronous guard checked before any fetch, released in finally.
  expect(source).toContain('if (busyRef.current) return')
  expect(source).toContain('busyRef.current = true')
  expect(source).toContain('busyRef.current = false')
  // Message + preview cleared at call start, so a failed re-preview or
  // unknown execute cannot leave the old eligible preview executable.
  const start = source.indexOf("setMessage('')")
  expect(start).toBeGreaterThan(-1)
  expect(source.indexOf('clearPreview()', start)).toBeGreaterThan(start)
  expect(source.indexOf('await postRecovery', start)).toBeGreaterThan(source.indexOf('clearPreview()', start))
  // Editing any bound input invalidates the preview.
  expect(source.match(/clearPreview\(\)/g)?.length).toBeGreaterThanOrEqual(6)
  // Unknown outcome verifies the same admission before any success claim.
  expect(source).toContain('verifyUnknownOutcome(target, reasonSnapshot, expectedEnrollmentId)')
  expect(source).not.toContain('res.json().catch(() => ({}))')
})

test('seq2450: blockers state only the record, never a launched/legitimate/not-returned story', () => {
  for (const issue of ['COHORT_ALREADY_LAUNCHED', 'WAITING_ALREADY_ACTIVATED', 'WAITING_ALREADY_RELEASED']) {
    const shown = humanWaitingIssueMessage(issue)
    expect(shown).not.toContain(issue)
    expect(shown).not.toContain('أُطلقت دفعة')
    expect(shown).not.toContain('شرعيًا')
    expect(shown).not.toContain('لم يُرجع')
    expect(shown).toContain('تحقق حاسم')
  }
  // RELEASED is not a launch; another cohort's launch is not this student.
  expect(humanWaitingIssueMessage('WAITING_ALREADY_RELEASED')).toContain('لا يعني إطلاق دفعة')
  expect(humanWaitingIssueMessage('COHORT_ALREADY_LAUNCHED')).toContain('لا يثبت أن هذا الطالب ضمنها')
  const source = readFileSync(
    new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  expect(source).not.toContain('humanWaitingLaunched')
  expect(source).not.toContain('لم يُرجع للانتظار')
  expect(source).toContain('{humanWaitingIssueMessage(issue)}')
})

test('seq2450/2458 unknown outcome: four cases, no bindPreview, retry blocked unless decisively completed', () => {
  const base = parseHumanWaitingDryRun(dryOk, 'adm-1')!
  // 1) ACTIVE after recovery then launch: recovery may have committed.
  const activeAfterLaunch = { ...base, enrollmentStatus: 'ACTIVE', eligible: false, issues: ['COHORT_ALREADY_LAUNCHED', 'WAITING_ALREADY_ACTIVATED'] }
  // 2) RELEASED without launch: release alone proves nothing either way.
  const releasedNoLaunch = { ...base, enrollmentStatus: 'ACTIVE', eligible: false, issues: ['WAITING_ALREADY_RELEASED'] }
  // 3) WAITING completed under the exact FK: the only decisive proof.
  const waitingCompleted = { ...base, enrollmentStatus: 'WAITING_HUMAN_COHORT', alreadyWaiting: true, actualCompleted: true, admissionEnrollmentLink: 'adm-1' }
  // 4) Eligible again: still uncertain, never "execution did not happen".
  const eligibleUncertain = { ...base }
  for (const preview of [activeAfterLaunch, releasedNoLaunch, eligibleUncertain]) {
    const outcome = humanWaitingUnknownOutcome(preview, 'adm-1', 'enr-1')
    expect(outcome.kind).toBe('uncertain')
    expect(outcome.bindPreview).toBe(false)
    expect(outcome.canRetry).toBe(false)
    expect(outcome.message).toContain('غير مؤكدة')
    expect(outcome.message).toContain('الإعادة ممنوعة')
    expect(outcome.message).not.toContain('التنفيذ لم يقع؛')
    expect(outcome.message).not.toContain('لم يُرجع')
  }
  const completed = humanWaitingUnknownOutcome(waitingCompleted, 'adm-1', 'enr-1')
  expect(completed.kind).toBe('completed')
  expect(completed.bindPreview).toBe(false)
  expect(completed.canRetry).toBe(false)
  expect(completed.message).toContain('أصبح بانتظار الدفعة')
  // Wrong enrollment / broken preview / partial waiting: uncertain too.
  expect(humanWaitingUnknownOutcome(waitingCompleted, 'adm-1', 'enr-2').kind).toBe('uncertain')
  expect(humanWaitingUnknownOutcome(null, 'adm-1', 'enr-1').kind).toBe('uncertain')
  expect(humanWaitingUnknownOutcome({ ...waitingCompleted, actualCompleted: false, admissionEnrollmentLink: null }, 'adm-1', 'enr-1').kind).toBe('uncertain')
  // Wiring: verifyUnknownOutcome never binds a preview, latches the
  // blocked admission, and both call() and canExecute honour the latch.
  const source = readFileSync(
    new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  const verify = source.slice(source.indexOf('async function verifyUnknownOutcome'), source.indexOf('async function call(dry: boolean)'))
  expect(verify).not.toContain('bindPreview(')
  expect(verify).toContain("setUnknownBlockedFor(target)")
  expect(verify).toContain("setUnknownBlockedFor('')")
  expect(source).toContain('if (!dry && unknownBlockedFor === target) return')
  expect(source).toContain('unknownBlockedFor !== target')
})
