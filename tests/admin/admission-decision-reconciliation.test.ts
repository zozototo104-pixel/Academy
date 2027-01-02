import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { admissionDecisionDialog, runAdminSensitiveAction } from '../../src/lib/admin-sensitive-actions'

// Exercise the actual component handler with a synthetic UI state and transport.
// There is no network, database, browser session or payment operation in this fixture.
const source = readFileSync(new URL('../../src/components/aact/AdminView.tsx', import.meta.url), 'utf8')
const begin = source.indexOf('  const setAdmissionStatus = async')
const end = source.indexOf('  const setReplacementFormOpen', begin)
if (begin < 0 || end <= begin) throw new Error('Admission handler boundary changed; update the fixture')
const handlerSource = new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(begin, end) + '\nreturn setAdmissionStatus;')
const makeHandler = new Function(
  'admissions', 'activeTab', 'sensitiveScope', 'sensitiveActionLock', 'sensitiveTargetIsCurrent',
  'runAdminSensitiveAction', 'confirmAction', 'admissionDecisionDialog', 'api', 'setAdmissions',
  'toast', 'load', 'reportStaleDecision', 'STATUS_LABEL', handlerSource,
)
const app = { id: 'fixture-admission', status: 'UNDER_REVIEW', reference: 'FIXTURE-123', fullName: 'طالب اصطناعي', program: 'برنامج اختباري' }
const saved = { ...app, status: 'REJECTED' }
const failure = (status?: number) => Object.assign(new Error('fixture transport response'), { status })
const response = (row: typeof app) => ({ applications: [row] })
const titles = {
  acknowledged: 'تم التحديث',
  uncertainRead: 'تعذّر تأكيد القرار؛ تم التحقق من الحالة الحالية',
  conflictRead: 'رفض الخادم القرار؛ تم تحديث الحالة',
  uncertain: 'تعذّر تأكيد نتيجة القرار',
}
type Scenario = {
  patch?: unknown; read?: unknown; changeAt?: 'patch' | 'read'; cancel?: boolean; expectedReads: number
  expectedStatus: string; expectedTitle?: string; expectLoad?: boolean
}
async function exercise(scenario: Scenario) {
  let rows = [app]
  let loads = 0
  const calls: { url: string; options: { method?: string; retry?: boolean; body?: string } }[] = []
  const toasts: { title: string; description: string; variant?: string }[] = []
  const scope = { current: {} }
  const lock = { current: false }
  const handler = makeHandler(
    rows, 'admissions', scope, lock, () => true, runAdminSensitiveAction,
    async () => !scenario.cancel, admissionDecisionDialog,
    async (url, options) => {
      calls.push({ url, options })
      const phase = options.method === 'PATCH' ? 'patch' : 'read'
      if (scenario.changeAt === phase) scope.current = {}
      const value = scenario[phase]
      if (value instanceof Error) throw value
      return value
    },
    (update: (previous: typeof rows) => typeof rows) => { rows = update(rows) },
    (message: typeof toasts[number]) => { toasts.push(message) },
    async () => { loads++ }, () => {}, {},
  ) as (id: string, status: string) => Promise<void>
  // A double click while the confirmation/request is pending is still one decision.
  await Promise.all([handler(app.id, saved.status), handler(app.id, saved.status)])
  const writes = calls.filter(call => call.options.method === 'PATCH')
  const reads = calls.filter(call => call.options.method !== 'PATCH')
  expect(writes).toHaveLength(scenario.cancel ? 0 : 1)
  expect(reads).toHaveLength(scenario.expectedReads)
  for (const call of writes) {
    expect(call.url).toBe('/api/admin/admissions')
    expect(call.options.retry).toBe(false)
    expect(JSON.parse(call.options.body!)).toEqual({ id: app.id, status: saved.status, expectedStatus: app.status })
  }
  for (const call of reads) {
    expect(call.options.retry).toBe(false)
    const query = new URL(call.url, 'http://fixture.invalid')
    expect(query.pathname).toBe('/api/admin/admissions')
    expect(query.searchParams.get('search')).toBe(app.reference)
    expect(query.searchParams.get('status')).toBe('ALL')
    expect(query.searchParams.get('kind')).toBe('STUDY')
  }
  expect(rows[0].status).toBe(scenario.expectedStatus)
  expect(toasts.map(item => item.title)).toEqual(scenario.expectedTitle ? [scenario.expectedTitle] : [])
  if (scenario.expectedTitle !== titles.acknowledged && toasts.length) expect(toasts[0].variant).toBe('destructive')
  if (scenario.expectedTitle === titles.uncertainRead) expect(toasts[0].description).toContain('لا يثبت ذلك أن الإجراء المطلوب نُفّذ من هذه الجلسة')
  expect(loads).toBe(scenario.expectLoad ? 1 : 0)
  expect(lock.current).toBe(false)
}

describe('admission decision acknowledgement and read-back', () => {
  test('official matching acknowledgement alone allows success', () => exercise({ patch: { ok: true, application: saved }, expectedReads: 0, expectedStatus: saved.status, expectedTitle: titles.acknowledged, expectLoad: true }))
  test('malformed acknowledgement is not treated as success', () => exercise({ patch: {}, read: response(saved), expectedReads: 1, expectedStatus: saved.status, expectedTitle: titles.uncertainRead, expectLoad: true }))
  test('unmatched acknowledgement ID does not establish success', () => exercise({ patch: { ok: true, application: { ...saved, id: 'other' } }, read: response(saved), expectedReads: 1, expectedStatus: saved.status, expectedTitle: titles.uncertainRead, expectLoad: true }))
  for (const status of [undefined, 408, 425, 429, 503]) {
    test(`lost or uncertain response ${status ?? 'network'} reads exact record without attributing success`, () => exercise({ patch: failure(status), read: response(saved), expectedReads: 1, expectedStatus: saved.status, expectedTitle: titles.uncertainRead, expectLoad: true }))
  }
  test('unchanged official status still does not prove the operation never happened', () => exercise({ patch: failure(), read: response(app), expectedReads: 1, expectedStatus: app.status, expectedTitle: titles.uncertainRead, expectLoad: true }))
  test('different official status is shown without falsely attributing it', () => exercise({ patch: failure(), read: response({ ...app, status: 'RESULT_APPROVED' }), expectedReads: 1, expectedStatus: 'RESULT_APPROVED', expectedTitle: titles.uncertainRead, expectLoad: true }))
  test('conflict remains a rejection even if another decision matches the requested status', () => exercise({ patch: failure(409), read: response(saved), expectedReads: 1, expectedStatus: saved.status, expectedTitle: titles.conflictRead, expectLoad: true }))
  test('neighboring record is not substituted for the intended record', () => exercise({ patch: failure(), read: response({ ...saved, id: 'other' }), expectedReads: 1, expectedStatus: app.status, expectedTitle: titles.uncertain }))
  test('unavailable read-back leaves the outcome uncertain', () => exercise({ patch: failure(), read: failure(503), expectedReads: 1, expectedStatus: app.status, expectedTitle: titles.uncertain }))
  test('selection changes before acknowledgement suppress the stale effect', () => exercise({ patch: { ok: true, application: saved }, changeAt: 'patch', expectedReads: 0, expectedStatus: app.status }))
  test('selection changes during read-back suppress the stale effect', () => exercise({ patch: failure(), read: response(saved), changeAt: 'read', expectedReads: 1, expectedStatus: app.status }))
  test('cancelling confirmation performs no write or read', () => exercise({ cancel: true, expectedReads: 0, expectedStatus: app.status }))
})
