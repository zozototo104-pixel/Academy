import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/components/aact/SupervisorView.tsx', 'utf8')
const start = source.indexOf('  const load = async () => {')
const end = source.indexOf('\n  async function reviewThesis', start)
if (start < 0 || end < 0) throw new Error('Supervisor roster load function not found')
const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(start, end))
const current = { id: 'old-admission', userId: 'student-a', programId: 'program-a' }
const next = { id: 'current-admission', userId: 'student-b', programId: 'program-b' }
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
function fixture(target?: typeof current) {
  const requests: ReturnType<typeof deferred<{ students: typeof current[] }>>[] = []
  const state = { students: [current], selectedId: current.id as string | null, academicState: { admissionId: current.id } as object | null, loading: false, rosterLoadError: false, toasts: 0 }
  const rosterRequestRef = { current: 0 }
  const selectedTarget = target ? { admissionId: target.id, studentId: target.userId, programId: target.programId } : undefined
  const supervisorTargetQuery = (scope: NonNullable<typeof selectedTarget>) =>
    new URLSearchParams({ admissionId: scope.admissionId, studentId: scope.studentId, programId: scope.programId }).toString()
  const rosterScope = selectedTarget ? supervisorTargetQuery(selectedTarget) : ''
  const currentConversation = { current: { rosterScope, admissionId: current.id, revision: 0 } }
  const load = new Function('target', 'api', 'setLoading', 'setStudents', 'setSelectedId', 'setAcademicState', 'setRosterLoadError', 'rosterRequestRef', 'toast', 'supervisorTargetQuery', 'currentConversation', 'rosterScope', js + '\nreturn load')(
    selectedTarget, () => { const d = deferred<{ students: typeof current[] }>(); requests.push(d); return d.promise },
    (v: boolean) => { state.loading = v }, (v: typeof current[]) => { state.students = v },
    (v: string | null | ((previous: string | null) => string | null)) => { state.selectedId = typeof v === 'function' ? v(state.selectedId) : v },
    (v: object | null) => { state.academicState = v }, (v: boolean) => { state.rosterLoadError = v }, rosterRequestRef,
    () => { state.toasts++ }, supervisorTargetQuery, currentConversation, rosterScope
  ) as () => Promise<void>
  return { load, requests, state, currentConversation }
}

describe('official supervisor roster read state', () => {
  test('failed unscoped roster read clears last private selection and reports read failure, not an empty roster', async () => {
    const f = fixture()
    const pending = f.load()
    f.requests[0].reject(Object.assign(new Error('scope changed'), { status: 503 }))
    await pending
    expect(f.state.students).toEqual([])
    expect(f.state.selectedId).toBeNull()
    expect(f.state.academicState).toBeNull()
    expect(f.state.rosterLoadError).toBe(true)
    expect(f.state.loading).toBe(false)
    const retry = f.load()
    f.requests[1].resolve({ students: [next] })
    await retry
    expect(f.state.students).toEqual([next])
    expect(f.state.selectedId).toBe(next.id)
    expect(f.state.rosterLoadError).toBe(false)
  })
  test('rejected latest roster cannot be replaced by an earlier delayed success', async () => {
    const f = fixture()
    const earlier = f.load(), latest = f.load()
    f.requests[1].reject(Object.assign(new Error('scope changed'), { status: 503 }))
    await latest
    f.requests[0].resolve({ students: [current] })
    await earlier
    expect(f.state.students).toEqual([])
    expect(f.state.rosterLoadError).toBe(true)
    expect(f.state.selectedId).toBeNull()
  })
  test('a delayed failure cannot clear a newer verified roster', async () => {
    const f = fixture()
    const earlier = f.load(), latest = f.load()
    f.requests[1].resolve({ students: [next] })
    await latest
    f.requests[0].reject(new Error('late network error'))
    await earlier
    expect(f.state.students).toEqual([next])
    expect(f.state.rosterLoadError).toBe(false)
    expect(f.state.toasts).toBe(0)
  })
  test('a response from an earlier target cannot replace a changed target before its next read starts', async () => {
    const f = fixture(current)
    const pending = f.load()
    f.currentConversation.current = { rosterScope: 'new-target', admissionId: next.id, revision: 1 }
    f.requests[0].resolve({ students: [next] })
    await pending
    expect(f.state.students).toEqual([current])
    expect(f.state.selectedId).toBe(current.id)
    expect(f.state.rosterLoadError).toBe(false)
  })
  test('verified empty scoped roster stays empty without a read error', async () => {
    const f = fixture(current)
    const pending = f.load()
    f.requests[0].resolve({ students: [next] })
    await pending
    expect(f.state.students).toEqual([])
    expect(f.state.selectedId).toBeNull()
    expect(f.state.rosterLoadError).toBe(false)
  })
})
