import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  HumanWaitingRecoveryPanel,
  applyUnknownOutcomeProof,
  humanWaitingIssueMessage,
  humanWaitingUnknownOutcome,
  isUnknownOutcomeLocked,
  lockUnknownOutcome,
  parseHumanWaitingDryRun,
  parseHumanWaitingError,
  parseHumanWaitingExecute,
  type HumanWaitingUnknownLocks,
  type HumanWaitingRecoverySelection,
  type HumanWaitingRecoverySession,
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

const selectionA: HumanWaitingRecoverySelection = {
  id: 'canonical-A-secret-id', fullName: 'طالب اختبار', program: 'برنامج أ', reference: 'REF-A',
}
const selectionB: HumanWaitingRecoverySelection = {
  id: 'canonical-B-secret-id', fullName: 'طالب اختبار', program: 'برنامج ب', reference: 'REF-B',
}
const sessionStub: HumanWaitingRecoverySession = {
  busy: false, setBusy: () => {}, busyRef: { current: false },
  unknownLocks: {}, setUnknownLocks: () => {},
}

test('panel demands an exact selection and displays name, program and visible reference, never the internal ID', () => {
  const closed = renderToStaticMarkup(<HumanWaitingRecoveryPanel selection={null} selectionRevision={0} session={sessionStub} />)
  expect(closed).toContain('ابحث بالاسم')
  expect(closed).not.toContain('تنفيذ الإرجاع للانتظار')
  const html = renderToStaticMarkup(<HumanWaitingRecoveryPanel selection={selectionA} selectionRevision={1} session={sessionStub} />)
  expect(html).toContain(selectionA.fullName)
  expect(html).toContain(selectionA.program)
  expect(html).toContain(selectionA.reference)
  expect(html).not.toContain(selectionA.id)
  expect(html).not.toContain('معرف طلب الالتحاق')
  expect(html).toContain('تنفيذ الإرجاع للانتظار')
  expect(html.match(/disabled=""/g)?.length).toBe(2)
  expect(html).not.toContain('لا موانع')
})

test('panel wiring: inputs lock while busy, double-submit guard, state cleared at start', () => {
  const source = readFileSync(
    new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  // Both editable inputs (reason, confirmation) lock in flight. The
  // target is selected by the admin list, not entered as an ID.
  expect(source.match(/disabled=\{busy\}/g)?.length).toBe(2)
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
  // Editing any bound input invalidates the preview, and explicit
  // selection revisions remount only the form.
  expect(source.match(/clearPreview\(\)/g)?.length).toBeGreaterThanOrEqual(5)
  expect(source).toContain('key={JSON.stringify([selection.id, selectionRevision])}')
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
  expect(verify).toContain('lockUnknownOutcome(locks, target, expectedEnrollmentId)')
  expect(verify).toContain('applyUnknownOutcomeProof(locks, preview)')
  expect(source).toContain('if (!dry && isUnknownOutcomeLocked(unknownLocks, target)) return')
  expect(source).toContain('!isUnknownOutcomeLocked(unknownLocks, target)')
  expect(source).not.toContain('unknownBlockedFor')
})

test('seq2495/2496 same session: lock map per admission+enrollment, only same proof lifts', () => {
  const completedFor = (admissionId: string, enrollmentId: string) => parseHumanWaitingDryRun({
    ...dryOk, admissionId, enrollmentId, admissionEnrollmentLink: admissionId,
    alreadyWaiting: true, actualCompleted: true, enrollmentStatus: 'WAITING_HUMAN_COHORT',
  }, admissionId)!
  // One panel session: A's execute outcome is uncertain -> A locked.
  let locks: HumanWaitingUnknownLocks = {}
  locks = lockUnknownOutcome(locks, 'adm-A', 'enr-A')
  expect(isUnknownOutcomeLocked(locks, 'adm-A')).toBe(true)
  // Case 1: a completed preview for B in the same session must NOT
  // lift A's lock (the old single latch cleared it here).
  locks = applyUnknownOutcomeProof(locks, completedFor('adm-B', 'enr-B'))
  expect(isUnknownOutcomeLocked(locks, 'adm-A')).toBe(true)
  expect(locks['adm-A']).toBe('enr-A')
  // Case 2: A's own completed preview under a DIFFERENT enrollment
  // must NOT lift it either — proof must name the locked enrollment.
  locks = applyUnknownOutcomeProof(locks, completedFor('adm-A', 'enr-other'))
  expect(isUnknownOutcomeLocked(locks, 'adm-A')).toBe(true)
  // FK mismatch / not-completed shapes never lift it.
  const base = completedFor('adm-A', 'enr-A')
  expect(isUnknownOutcomeLocked(applyUnknownOutcomeProof(locks, { ...base, admissionEnrollmentLink: 'adm-B' }), 'adm-A')).toBe(true)
  expect(isUnknownOutcomeLocked(applyUnknownOutcomeProof(locks, { ...base, actualCompleted: false }), 'adm-A')).toBe(true)
  expect(isUnknownOutcomeLocked(applyUnknownOutcomeProof(locks, null), 'adm-A')).toBe(true)
  // A second uncertain admission coexists; neither overwrites the other,
  // and re-locking A keeps its first expected enrollment.
  locks = lockUnknownOutcome(locks, 'adm-B', 'enr-B')
  locks = lockUnknownOutcome(locks, 'adm-A', 'enr-replacement')
  expect(locks).toEqual({ 'adm-A': 'enr-A', 'adm-B': 'enr-B' })
  // Only decisive proof for the SAME admission + enrollment + FK lifts
  // A's lock, and B's lock survives it untouched.
  locks = applyUnknownOutcomeProof(locks, completedFor('adm-A', 'enr-A'))
  expect(isUnknownOutcomeLocked(locks, 'adm-A')).toBe(false)
  expect(locks).toEqual({ 'adm-B': 'enr-B' })
  locks = applyUnknownOutcomeProof(locks, completedFor('adm-B', 'enr-B'))
  expect(locks).toEqual({})
})

// Run the actual component handlers with a tiny state/JSX adapter, not a
// live browser or API. React's keyed child lifetime is modeled explicitly;
// parent session state is preserved. Fetch is injected per harness.
type FixtureNode = { type: any; props: any; key?: unknown }
function panelHarness() {
  const file = readFileSync(new URL('../../src/components/aact/HumanWaitingRecoveryPanel.tsx', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(file, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText
  let currentStates: unknown[] = [], hookIndex = 0, lastKey: unknown = null
  let selection: HumanWaitingRecoverySelection | null = null, revision = 0
  let busy = false, locks: HumanWaitingUnknownLocks = {}
  const busyRef = { current: false }
  const requests: any[] = []
  let response: (body: any) => Promise<any> = async body => ({ ok: true, json: async () => preview(body.admissionId) })
  const jsx = (type: any, props: any, key?: unknown): FixtureNode => ({ type, props: props ?? {}, key })
  const mockReact = { useState(initial: any) {
    const states = currentStates, i = hookIndex++
    if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
    return [states[i], (value: any) => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
  } }
  const exportsMock: Record<string, any> = {}
  new Function('exports', 'require', 'fetch', compiled)(exportsMock,
    (name: string) => name === 'react' ? mockReact : name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'fragment' } : (() => { throw new Error(name) })(),
    async (url: string, options: any) => {
      expect(url).toBe('/api/admin/enrollments/human-waiting-recovery')
      const body = JSON.parse(options.body)
      requests.push(body)
      return response(body)
    })
  function preview(id: string, completes = false, enrollment = `enr-${id}`) {
    return { ...dryOk, admissionId: id, enrollmentId: enrollment,
      admissionEnrollmentLink: completes ? id : null, enrollmentStatus: completes ? 'WAITING_HUMAN_COHORT' : 'ACTIVE',
      alreadyWaiting: completes, actualCompleted: completes }
  }
  function nodes(node: any): FixtureNode[] {
    if (!node || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(nodes)
    return [node, ...nodes(node.props?.children)]
  }
  function render() {
    const session = { busy, busyRef, unknownLocks: locks,
      setBusy: (value: boolean) => { busy = value },
      setUnknownLocks: (value: (old: HumanWaitingUnknownLocks) => HumanWaitingUnknownLocks) => { locks = value(locks) } }
    const tree = exportsMock.HumanWaitingRecoveryPanel({ selection, selectionRevision: revision, session })
    const child = nodes(tree).find(n => typeof n.type === 'function')
    if (!child) { lastKey = null; currentStates = []; return [] }
    if (lastKey !== child.key) { lastKey = child.key; currentStates = [] }
    hookIndex = 0
    return nodes(child.type(child.props))
  }
  const input = (i: number) => render().filter(n => n.type === 'input')[i]
  const button = (i: number) => render().filter(n => n.type === 'button')[i]
  const select = (next: HumanWaitingRecoverySelection | null) => { selection = next; revision++; render() }
  function confirm() {
    input(0).props.onChange({ target: { value: 'سبب اختبار اصطناعي' } })
    input(1).props.onChange({ target: { checked: true } })
  }
  return { select, confirm, button, requests, preview, locks: () => locks, setResponse: (fn: typeof response) => { response = fn } }
}

test('same-name distinct applications use only selected canonical ID; reselect requires reason, confirmation and fresh preview', async () => {
  const h = panelHarness()
  h.select(selectionA)
  h.confirm()
  await h.button(0).props.onClick()
  expect(h.requests[0]).toMatchObject({ admissionId: selectionA.id, dryRun: true })
  expect(h.button(1).props.disabled).toBe(false)
  h.select(selectionB)
  expect(h.button(1).props.disabled).toBe(true)
  expect(h.button(0).props.disabled).toBe(true)
  h.confirm()
  await h.button(0).props.onClick()
  expect(h.requests.at(-1)).toMatchObject({ admissionId: selectionB.id, dryRun: true })
  h.select(selectionA)
  expect(h.button(1).props.disabled).toBe(true)
  h.confirm()
  expect(h.button(1).props.disabled).toBe(true)
  await h.button(0).props.onClick()
  expect(h.requests.at(-1)).toMatchObject({ admissionId: selectionA.id, dryRun: true })
  expect(h.button(1).props.disabled).toBe(false)
  h.select(selectionA) // same selected identity, fresh explicit revision
  expect(h.button(1).props.disabled).toBe(true)
})

test('late dry-run response after A->B->A cannot bind the new form', async () => {
  const h = panelHarness()
  let resolve!: (value: any) => void
  h.setResponse(() => new Promise(r => { resolve = r }))
  h.select(selectionA); h.confirm()
  const old = h.button(0).props.onClick()
  h.select(selectionB)
  expect(h.button(0).props.disabled).toBe(true)
  h.select(selectionA)
  resolve({ ok: true, json: async () => h.preview(selectionA.id) })
  await old
  expect(h.button(0).props.disabled).toBe(true)
  h.confirm()
  expect(h.button(1).props.disabled).toBe(true)
  expect(h.requests).toHaveLength(1)
})

test('unknown execute remains locked for A across navigation, B completion and A re-selection', async () => {
  const h = panelHarness()
  h.select(selectionA); h.confirm()
  await h.button(0).props.onClick()
  let resolve!: (value: any) => void
  h.setResponse(async body => body.dryRun
    ? { ok: true, json: async () => h.preview(body.admissionId) }
    : new Promise(r => { resolve = r }))
  const pending = h.button(1).props.onClick()
  expect(h.requests.at(-1)).toMatchObject({ admissionId: selectionA.id, dryRun: false, expectedEnrollmentId: `enr-${selectionA.id}` })
  h.select(null); h.select(selectionB)
  resolve({ ok: false, json: async () => { throw new Error('synthetic lost response') } })
  await pending
  expect(h.locks()).toEqual({ [selectionA.id]: `enr-${selectionA.id}` })
  h.setResponse(async body => ({ ok: true, json: async () => h.preview(body.admissionId, body.admissionId === selectionB.id) }))
  h.confirm(); await h.button(0).props.onClick()
  h.select(selectionA); h.confirm(); await h.button(0).props.onClick()
  expect(h.button(1).props.disabled).toBe(true)
  expect(h.locks()[selectionA.id]).toBe(`enr-${selectionA.id}`)
  h.setResponse(async body => ({ ok: true, json: async () => h.preview(body.admissionId, true, 'different-enrollment') }))
  await h.button(0).props.onClick()
  expect(h.locks()[selectionA.id]).toBe(`enr-${selectionA.id}`)
  h.setResponse(async body => ({ ok: true, json: async () => h.preview(body.admissionId, true) }))
  await h.button(0).props.onClick()
  expect(h.locks()).toEqual({})
  expect(h.button(1).props.disabled).toBe(true) // already recovered, not a retry
  expect(h.requests.filter(x => !x.dryRun)).toHaveLength(1)
})

test('AdminView reuses the existing study admission search and keeps session lock above selection', () => {
  const source = readFileSync(new URL('../../src/components/aact/AdminView.tsx', import.meta.url), 'utf8')
  expect(source).toContain('selectedAdmissionId ? admissions.find((x) => x.id === selectedAdmissionId)')
  expect(source).toContain('id: selectedAdmission.id, fullName: selectedAdmission.fullName, program: selectedAdmission.program, reference: selectedAdmission.reference')
  expect(source).toContain('selectionRevision={admissionSelection.revision}')
  expect(source).toContain('unknownLocks: recoveryUnknownLocks, setUnknownLocks: setRecoveryUnknownLocks')
  expect(source).toContain('busyRef: recoveryBusyRef')
  expect(source).toContain('selectAdmissionFromCurrentResults(a.id)')
  expect(source).toContain('invalidateAdmissionResults(); setSelectedAdmissionId(null); setAdmissionSearch(v)')
  expect(source).toContain("setAdmissionSelection(previous => ({ id, revision: previous.revision + 1, recoverySelected: true }))")
})

test('multiple applications for the same student and program, and two unresolved executions, stay separately bound', async () => {
  const h = panelHarness()
  const otherApplication = { ...selectionA, id: 'canonical-second-application', reference: 'REF-SECOND' }
  h.setResponse(async body => body.dryRun
    ? { ok: true, json: async () => h.preview(body.admissionId) }
    : { ok: false, json: async () => { throw new Error('synthetic lost response') } })
  h.select(selectionA); h.confirm(); await h.button(0).props.onClick()
  await h.button(1).props.onClick()
  h.select(otherApplication); h.confirm(); await h.button(0).props.onClick()
  await h.button(1).props.onClick()
  expect(h.locks()).toEqual({
    [selectionA.id]: `enr-${selectionA.id}`,
    [otherApplication.id]: `enr-${otherApplication.id}`,
  })
  h.select(selectionA); h.confirm(); await h.button(0).props.onClick()
  expect(h.button(1).props.disabled).toBe(true)
  expect(h.requests.filter(x => !x.dryRun).map(x => [x.admissionId, x.expectedEnrollmentId])).toEqual([
    [selectionA.id, `enr-${selectionA.id}`],
    [otherApplication.id, `enr-${otherApplication.id}`],
  ])
})
