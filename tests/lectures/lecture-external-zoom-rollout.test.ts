import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const actor = { id: 'admin', role: 'ADMIN' }
const series = { id: 'series', programId: 'program', title: 'QA', timezone: 'UTC', durationMin: 45 }
const invitation = 'https://us02web.zoom.us/j/12345678901?pwd=qa-invitation'
let existingProvider = 'OTHER'
const original = {
  id: 'session', seriesId: series.id, series, status: 'SCHEDULED',
  startsAt: new Date('2030-06-01T12:00:00Z'), endsAt: new Date('2030-06-01T12:45:00Z'),
  deliveryMode: 'EXTERNAL_LINK', meetingUrl: invitation, meetingPasscode: null,
}
const create = mock(async ({ data }: { data: { provider: string } }) => ({ id: 'new', ...data }))
const update = mock(async ({ data }: { data: { provider?: string } }) => ({ ...original, ...data }))
const tx = {
  lectureSeries: { create: mock(async () => series) },
  lectureSession: { create, updateMany: mock(async () => ({ count: 1 })), createMany: mock(async () => ({ count: 1 })) },
}
const transaction = mock(async (run: (input: typeof tx) => Promise<unknown>) => run(tx))
mock.module('@/lib/db', () => ({ db: {
  lectureSeries: { findUnique: async () => series },
  lectureSession: { findUnique: async () => ({ ...original, provider: existingProvider }), findFirst: async () => null, create, update },
  program: { findUnique: async () => ({ id: series.programId, titleAr: 'QA' }) },
  user: { findUnique: async () => actor },
  $transaction: transaction,
} }))
mock.module('@/lib/lectures/manage', () => ({
  auditLecture: async () => undefined, notifyProgramStudents: async () => undefined,
  canManageProgram: async () => true, canManageSeries: () => true, canManageSession: () => true,
  getProgramStudentIds: async () => [], isAdmin: () => true,
  programLecturesEnabled: () => true, requireLectureManager: async () => actor,
}))
mock.module('@/lib/supervisor-scope', () => ({
  canAccessProgram: async () => true, supervisorProgramIds: async () => [], supervisorStudentIds: async () => [],
}))
mock.module('@/lib/lectures/cohort-audience', () => ({ getCohortSchedulingAudience: async () => null }))

const { POST: createSeries } = await import('@/app/api/admin/lectures/series/route')
const { POST: addSession } = await import('@/app/api/admin/lectures/sessions/route')
const { PATCH: editSession } = await import('@/app/api/admin/lectures/sessions/[id]/route')
const { POST: postpone } = await import('@/app/api/admin/lectures/sessions/[id]/postpone/route')

const envKeys = ['LECTURES_ENABLED', 'LECTURES_EXTERNAL_ZOOM_ENABLED', 'VERCEL_ENV'] as const
const saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
afterEach(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})
beforeEach(() => {
  process.env.LECTURES_ENABLED = 'true'
  process.env.VERCEL_ENV = 'preview'
  delete process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
  existingProvider = 'OTHER'
  create.mockClear()
  update.mockClear()
  transaction.mockClear()
})

const params = { params: Promise.resolve({ id: 'session' }) }
const req = (body: Record<string, unknown>, method = 'POST') =>
  new NextRequest('https://academy.test/api/admin/lectures', { method, body: JSON.stringify(body) })
const date = { startDate: '2030-06-08', timeOfDay: '12:00' }
const external = { provider: 'ZOOM_EXTERNAL', meetingUrl: invitation }
const seriesInput = {
  ...date, programId: series.programId, title: 'QA', timezone: 'UTC', durationMin: 45,
  recurring: true, occurrenceCount: 2, ...external,
}

for (const mode of ['unconfigured preview', 'production even with the flag']) {
  test(`external provider cannot be written in ${mode}`, async () => {
    if (mode.startsWith('production')) {
      process.env.VERCEL_ENV = 'production'
      process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = 'true'
    }
    const blocked = [
      await createSeries(req(seriesInput)),
      await addSession(req({ seriesId: series.id, ...date, ...external })),
      await addSession(req({ seriesId: series.id, ...date, provider: external.provider, deliveryMode: 'RECORDED_ONLY' })),
      await editSession(req(external, 'PATCH'), params),
    ]
    existingProvider = external.provider
    blocked.push(await editSession(req({ meetingUrl: invitation }, 'PATCH'), params))
    blocked.push(await postpone(req({ startsAt: '2030-06-08T12:00:00.000Z' }), params))
    for (const result of blocked) {
      expect(result.status).toBe(409)
      expect((await result.json()).code).toBe('LECTURE_EXTERNAL_ZOOM_DISABLED')
    }
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(transaction).not.toHaveBeenCalled()
  })
}

test('legacy MEET works when paused and preview QA needs an explicit opt-in', async () => {
  const legacy = await addSession(req({ seriesId: series.id, ...date, provider: 'MEET', meetingUrl: 'https://meet.google.com/aaa-bbbb-ccc' }))
  expect(legacy.status).toBe(201)
  process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = 'true'
  const optedIn = await addSession(req({ seriesId: series.id, ...date, ...external }))
  expect(optedIn.status).toBe(201)
  expect(create.mock.calls.map(([entry]) => entry.data.provider)).toEqual(['MEET', 'ZOOM_EXTERNAL'])
})
