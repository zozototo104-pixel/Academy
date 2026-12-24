import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  HUMAN_WAITING_LAUNCHED_MESSAGE,
  HumanWaitingRecoveryPanel,
  humanWaitingIssueMessage,
  humanWaitingLaunched,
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

test('seq2428: launch racing recovery reads as launched, never raw code or nothing-changed', () => {
  // Synthetic race: eligible preview, then the cohort launches before
  // execute; the refusal/preview carries the launched issue.
  for (const issue of ['COHORT_ALREADY_LAUNCHED', 'WAITING_ALREADY_ACTIVATED', 'WAITING_ALREADY_RELEASED']) {
    expect(humanWaitingLaunched([issue])).toBe(true)
    const shown = humanWaitingIssueMessage(issue)
    expect(shown).toContain('أُطلقت دفعة المحاضر البشري')
    expect(shown).not.toContain(issue)
  }
  expect(humanWaitingLaunched(['ENROLLMENT_NOT_ACTIVE'])).toBe(false)
  expect(HUMAN_WAITING_LAUNCHED_MESSAGE).toContain('أصبح تفعيل الطالب شرعيًا')
  expect(HUMAN_WAITING_LAUNCHED_MESSAGE).not.toContain('لم يتغير أي سجل')
  // Wiring: refusal, dry-run and unknown-outcome paths all use it.
  const source = readFileSync(
    new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  expect(source.match(/HUMAN_WAITING_LAUNCHED_MESSAGE/g)?.length).toBeGreaterThanOrEqual(4)
  expect(source).toContain('{humanWaitingIssueMessage(issue)}')
})
