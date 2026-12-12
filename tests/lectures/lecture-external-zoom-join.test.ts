import { beforeEach, expect, mock, test } from 'bun:test'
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

beforeEach(() => {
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
