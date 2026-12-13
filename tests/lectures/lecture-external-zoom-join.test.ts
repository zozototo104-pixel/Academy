import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const invitation = 'https://us02web.zoom.us/j/12345678901?pwd=qa-invitation'
let member = true
let inWindow = true
let provider = 'ZOOM_EXTERNAL'
let meetingUrl = invitation
const attendance = mock(async (_payload: unknown) => ({}))
mock.module('@/lib/db', () => ({
  db: {
    lectureSession: { findUnique: async () => ({
      provider, meetingUrl, meetingPasscode: null, deliveryMode: 'EXTERNAL_LINK',
      status: 'SCHEDULED', startsAt: new Date(Date.now() + (inWindow ? 5 : 100) * 60_000),
      endsAt: new Date(Date.now() + 120 * 60_000), series: { programId: 'p', cohortId: 'c', unitId: null },
    }) },
    lectureAttendance: { upsert: attendance },
  },
}))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'student', name: 'QA' }) }))
mock.module('@/lib/rate-limit', () => ({ checkDatabaseRateLimit: async () => ({ ok: true }) }))
mock.module('@/lib/lectures/access', () => ({ canStudentAccessProgram: async () => true }))
mock.module('@/lib/lectures/cohort-audience', () => ({ isCohortLectureMember: async () => member }))
const { POST } = await import('@/app/api/my/lectures/[sessionId]/join/route')

const originalEnvironment = process.env.VERCEL_ENV
const originalFlag = process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
afterEach(() => {
  if (originalEnvironment === undefined) delete process.env.VERCEL_ENV
  else process.env.VERCEL_ENV = originalEnvironment
  if (originalFlag === undefined) delete process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
  else process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = originalFlag
})
beforeEach(() => {
  process.env.VERCEL_ENV = 'preview'
  process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = 'true'
  member = true
  inWindow = true
  provider = 'ZOOM_EXTERNAL'
  meetingUrl = invitation
  attendance.mockClear()
})
function join(view = '') {
  return POST(new NextRequest('https://academy.test/api/my/lectures/session/join' + view, { method: 'POST' }), {
    params: Promise.resolve({ sessionId: 'session' }),
  })
}

test('external invitation keeps its token, uses no SDK payload and records JOINED without overwriting attendance', async () => {
  const res = await join()
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(await res.json()).toEqual({ provider: 'ZOOM_EXTERNAL', meetingUrl: invitation, meetingPasscode: null })
  expect(attendance.mock.calls).toEqual([[{
    where: { sessionId_userId: { sessionId: 'session', userId: 'student' } },
    create: { sessionId: 'session', userId: 'student', status: 'JOINED' },
    update: {},
  }]])
})

test('external invitation stays private outside the cohort or permitted time window', async () => {
  member = false
  const outside = await join()
  expect(outside.status).toBe(404)
  expect(await outside.text()).not.toContain(invitation)
  member = true
  inWindow = false
  const early = await join()
  expect(early.status).toBe(403)
  expect(await early.text()).not.toContain(invitation)
  expect(attendance).not.toHaveBeenCalled()
})

test('rejects the embedded client endpoint for external links, and retains protected legacy Zoom behavior', async () => {
  expect((await join('?view=client')).status).toBe(400)
  for (const legacy of ['ZOOM', 'OTHER']) {
    provider = legacy
    const res = await join()
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('ZOOM_PASSCODE_REQUIRED')
  }
  provider = 'ZOOM_EXTERNAL'
  meetingUrl = 'https://zoom.us/s/12345678901?zak=private'
  const invalid = await join()
  expect(invalid.status).toBe(409)
  expect(await invalid.text()).not.toContain('zak')
  expect(attendance).not.toHaveBeenCalled()
})

test('while paused, neither Preview nor Production returns the invitation or records attendance', async () => {
  delete process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
  for (const environment of ['preview', 'production']) {
    process.env.VERCEL_ENV = environment
    const res = await join()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      code: 'LECTURE_EXTERNAL_ZOOM_DISABLED',
      error: expect.any(String),
    })
  }
  expect(attendance).not.toHaveBeenCalled()
})

test('explicit production opt-in keeps normal invitation handling', async () => {
  process.env.VERCEL_ENV = 'production'
  process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = 'true'
  const res = await join()
  expect(res.status).toBe(200)
  expect((await res.json()).meetingUrl).toBe(invitation)
  expect(attendance).toHaveBeenCalledTimes(1)
})
