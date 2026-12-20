import { expect, test } from 'bun:test'

test('the lecture board accepts only verified students of the current human program', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { renderToStaticMarkup } from 'react-dom/server'

    let user = null
    let verified = false
    let programs = []
    mock.module('@/lib/auth', () => ({ getCurrentUser: async () => user }))
    mock.module('@/lib/email-verification', () => ({ shouldRequireEmailVerification: () => !verified }))
    mock.module('@/lib/lectures/access', () => ({ getActiveLectureProgramIds: async (...args) => {
      assert.deepEqual(args, ['test-student', false, true])
      return programs
    }}))
    mock.module('@/components/campus/LectureScreen', () => ({
      LectureScreen: ({ programId, initialView }) => programId + ':' + initialView,
    }))
    const { default: show } = await import('./src/app/campus/lectures/[programId]/page')
    const board = async (programId, view) => renderToStaticMarkup(await show({
      params: Promise.resolve({ programId }),
      searchParams: Promise.resolve({ view }),
    }))
    assert.match(await board('A', 'recordings'), /لم نجد جلسة نشطة/)
    user = { id: 'test-student', role: 'SUPERVISOR' }
    assert.match(await board('A', 'recordings'), /هذه شاشة الطالب/)
    user.role = 'STUDENT'
    assert.match(await board('A', 'recordings'), /أكّد بريد/)
    verified = true
    programs = ['A']
    assert.match(await board('B', 'recordings'), /لم نجد تسجيلًا نشطًا/)
    assert.match(await board('A', 'recordings'), /A:recordings/)
    assert.match(await board('B', 'papers'), /لم نجد تسجيلًا نشطًا/)
    assert.match(await board('A', 'papers'), /A:papers/)
    assert.match(await board('A', 'meetings'), /A:meetings/)
    assert.match(await board('A', ['recordings','meetings']), /A:meetings/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
