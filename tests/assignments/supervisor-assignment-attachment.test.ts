import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { respondWithSupervisorAssignmentAttachment as download } from '../../src/lib/supervisor-assignment-attachment'

const actor = { id: 'actual-supervisor', role: 'SUPERVISOR' }
const row = {
  userId: 'student-a', assignment: { programId: 'program-a' }, submittedAt: new Date(123),
  fileName: 'مشروع.pdf', fileStorageKey: 'assignments/student-a/project.pdf',
  fileStorageProvider: 'local', size: 3,
}
const fixture = () => {
  let current = row, owner = actor.id, reads = 0, checks = 0
  return {
    deps: {
      load: async (id: string) => id === 'submitted' ? current : null,
      assertScope: async (user: typeof actor, submission: Pick<typeof row, 'assignment'>) => {
        checks++
        if (user.role !== 'ADMIN' && (user.id !== owner || submission.assignment.programId !== 'program-a'))
          throw Object.assign(new Error('FORBIDDEN'), { status: 403 })
      },
      read: async (input: { key: string; provider: string }) => {
        assert.equal(input.key, row.fileStorageKey)
        assert.equal(input.provider, row.fileStorageProvider)
        reads++
        return { buffer: Uint8Array.of(1, 2, 3) }
      },
    },
    setRow: (next: typeof row) => { current = next },
    assign: (next: string) => { owner = next },
    counts: () => [reads, checks],
  }
}

test('direct scoped attachment returns original bytes, not a storage redirect', async () => {
  const f = fixture()
  const response = await download('submitted', actor, f.deps)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('location'), null)
  assert.match(response.headers.get('cache-control') || '', /no-store/)
  assert.match(response.headers.get('content-disposition') || '', /attachment.*filename\*=UTF-8/)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(1, 2, 3))
  assert.deepEqual(f.counts(), [1, 2])
})

test('unrelated supervisor and another program never trigger a storage read', async () => {
  const f = fixture()
  await assert.rejects(download('submitted', { ...actor, id: 'another-supervisor' }, f.deps), { message: 'FORBIDDEN' })
  f.setRow({ ...row, assignment: { programId: 'program-b' } })
  await assert.rejects(download('submitted', actor, f.deps), { message: 'FORBIDDEN' })
  assert.deepEqual(f.counts(), [0, 2])
})

test('student and file outside the submission owner namespace never reach storage', async () => {
  const f = fixture()
  assert.equal((await download('submitted', { id: 'student-b', role: 'STUDENT' }, f.deps)).status, 403)
  f.setRow({ ...row, fileStorageKey: 'assignments/student-b/another.pdf' })
  assert.equal((await download('submitted', actor, f.deps)).status, 404)
  assert.deepEqual(f.counts(), [0, 1])
})

test('reassignment during storage read prevents the response', async () => {
  const f = fixture()
  const read = f.deps.read
  await assert.rejects(download('submitted', actor, {
    ...f.deps, read: async input => { const value = await read(input); f.assign('another-supervisor'); return value },
  }), { message: 'FORBIDDEN' })
  assert.deepEqual(f.counts(), [1, 2])
})

test('new submission version is not returned as the version under review', async () => {
  const f = fixture()
  const read = f.deps.read
  const response = await download('submitted', actor, {
    ...f.deps, read: async input => { const value = await read(input); f.setRow({ ...row, submittedAt: new Date(124) }); return value },
  })
  assert.equal(response.status, 409)
  assert.deepEqual(f.counts(), [1, 1])
})
