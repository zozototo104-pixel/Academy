import { afterAll, expect, mock, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

if (process.env.AACT_ZOOM_ROLLOUT_PG !== '1') {
  test.skip('external Zoom activation and rollback need disposable PostgreSQL', () => {})
} else {
  const raw = process.env.DATABASE_URL
  const target = new URL(raw ?? '')
  const dedicated = target.pathname === '/flexible_ci'
    || (target.pathname === '/postgres' && target.port === '55494')
  if (target.hostname !== '127.0.0.1' || !dedicated || process.env.DIRECT_URL !== raw) {
    throw new Error('The Zoom rollout rehearsal requires its dedicated disposable loopback database')
  }
  const db = new PrismaClient({ datasourceUrl: target.toString() })
  const prefix = 'external-zoom-rollout-' + randomUUID()
  const admin = { id: prefix + '-admin', name: 'QA administrator', role: 'ADMIN' }
  const student = { id: prefix + '-student', name: 'QA student', role: 'STUDENT' }
  let viewer = student
  const keys = ['VERCEL_ENV', 'LECTURES_ENABLED', 'LECTURES_EXTERNAL_ZOOM_ENABLED'] as const
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const invitation = 'https://us02web.zoom.us/j/12345678901?pwd=qa-invitation'
  const ordinary = 'https://meet.google.com/aaa-bbbb-ccc'
  const seriesId = prefix + '-series'
  const programId = prefix + '-program'

  mock.module('@/lib/db', () => ({ db }))
  mock.module('@/lib/auth', () => ({ requireUser: async () => viewer, getCurrentUser: async () => admin }))
  mock.module('@/lib/lectures/manage', () => ({
    requireLectureManager: async () => admin, isAdmin: () => true, canManageSeries: () => true,
    notifyProgramStudents: async () => undefined, auditLecture: async () => undefined, getProgramStudentIds: async () => [], getLectureRecipientIds: async () => [],
  }))
  mock.module('@/lib/lectures/access', () => ({
    canStudentAccessProgram: async (id: string, program: string) => id === student.id && program === programId,
    getActiveLectureProgramIds: async () => [programId],
    studentSessionInclude: (userId: string) => ({
      attendances: { where: { userId } },
      series: { include: { program: { select: { titleAr: true } }, supervisor: { select: { name: true } } } },
    }),
  }))
  mock.module('@/lib/lectures/cohort-audience', () => ({
    isCohortLectureMember: async () => true,
    studentLectureAudience: (_userId: string, ids: string[]) => ({ programId: { in: ids } }),
  }))
  mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
  mock.module('@/lib/rate-limit', () => ({ checkDatabaseRateLimit: async () => ({ ok: true }) }))

  const { POST: addSession } = await import('@/app/api/admin/lectures/sessions/route')
  const { GET: adminSessions } = await import('@/app/api/admin/lectures/sessions/list/route')
  const { GET: studentSessions } = await import('@/app/api/my/lectures/route')
  const { POST: boardCommand } = await import('@/app/api/campus/board/route')
  const { POST: studentJoin } = await import('@/app/api/my/lectures/[sessionId]/join/route')
  const req = (body?: object) => new NextRequest('https://academy.test/api/lectures', body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined)
  const join = (id: string) => studentJoin(new NextRequest('https://academy.test/api/my/lectures/join', { method: 'POST' }),
    { params: Promise.resolve({ sessionId: id }) })
  const slot = (offsetMin: number) => {
    const date = new Date(Date.now() + offsetMin * 60_000).toISOString()
    return { startDate: date.slice(0, 10), timeOfDay: date.slice(11, 16) }
  }

  afterAll(async () => {
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key]
      else process.env[key] = original[key]
    }
    try {
      await db.program.deleteMany({ where: { id: programId } })
      await db.user.deleteMany({ where: { id: { in: [admin.id, student.id] } } })
    } finally { await db.$disconnect() }
  })

  test('off → on → off retains a real external lecture and confirmed attendance on the same database', async () => {
    process.env.VERCEL_ENV = 'production'
    process.env.LECTURES_ENABLED = 'true'
    delete process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
    await db.user.createMany({ data: [
      { ...admin, role: 'ADMIN', email: prefix + '-admin@example.test', password: 'test-only' },
      { ...student, role: 'STUDENT', email: prefix + '-student@example.test', password: 'test-only' },
    ] })
    await db.program.create({ data: {
      id: programId, slug: programId, titleAr: 'برنامج اختباري', category: 'DIPLOMA', description: 'Synthetic only',
    } })
    await db.lectureSeries.create({ data: {
      id: seriesId, title: 'لقاء اختباري', programId, supervisorId: admin.id, createdById: admin.id, durationMin: 45,
    } })
    const external = { seriesId, ...slot(2), provider: 'ZOOM_EXTERNAL', meetingUrl: invitation }
    expect((await adminSessions(req())).status).toBe(200)
    expect((await (await adminSessions(req())).json()).externalZoomEnabled).toBe(false)
    expect((await addSession(req(external))).status).toBe(409)
    expect(await db.lectureSession.count({ where: { seriesId } })).toBe(0)

    process.env.LECTURES_EXTERNAL_ZOOM_ENABLED = 'true'
    expect((await (await adminSessions(req())).json()).externalZoomEnabled).toBe(true)
    const created = await addSession(req(external))
    expect(created.status).toBe(201)
    const id = (await created.json()).session.id as string
    expect((await db.lectureSession.findUniqueOrThrow({ where: { id } })).provider).toBe('ZOOM_EXTERNAL')
    expect((await (await studentSessions(req())).json()).sessions[0]).toMatchObject({ id, canJoin: true })
    const click = await join(id)
    expect(click.status).toBe(200)
    expect(await click.json()).toEqual({ meetingUrl: invitation, meetingPasscode: null, provider: 'ZOOM_EXTERNAL' })
    const attendanceKey = { sessionId_userId: { sessionId: id, userId: student.id } }
    expect((await db.lectureAttendance.findUniqueOrThrow({ where: attendanceKey })).status).toBe('JOINED')
    const confirmedAt = new Date()
    await db.lectureAttendance.update({ where: attendanceKey, data: { status: 'PRESENT', confirmedAt, confirmedById: admin.id } })
    expect((await join(id)).status).toBe(200)
    expect((await db.lectureAttendance.findUniqueOrThrow({ where: attendanceKey })).status).toBe('PRESENT')
    viewer = { ...student, id: prefix + '-unrelated' }
    expect((await join(id)).status).toBe(404)
    viewer = student

    // Test an in-progress room. Old Campus clients cannot end the canonical
    // session or remove a confirmed student by calling the board.
    const originalSession = await db.lectureSession.update({
      where:{id},data:{startsAt:new Date(Date.now()-60_000)},
    })
    for (const action of ['start','end']) {
      const response=await boardCommand(new NextRequest('https://academy.test/api/campus/board?id='+id,{
        method:'POST',headers:{'content-type':'application/json','sec-fetch-site':'same-origin'},
        body:JSON.stringify({action}),
      }))
      expect(response.status).toBe(409)
    }
    const sameSession=await db.lectureSession.findUniqueOrThrow({where:{id}})
    expect(sameSession).toMatchObject({status:originalSession.status,startsAt:originalSession.startsAt,endsAt:originalSession.endsAt})
    expect((await join(id)).status).toBe(200)
    expect((await db.lectureAttendance.findUniqueOrThrow({ where: attendanceKey })).status).toBe('PRESENT')

    // Deactivate on the same database, without an inverse migration or restore.
    delete process.env.LECTURES_EXTERNAL_ZOOM_ENABLED
    const pausedAdmin = await (await adminSessions(req())).json()
    expect(pausedAdmin.externalZoomEnabled).toBe(false)
    expect(pausedAdmin.sessions.find((s: { id: string }) => s.id === id)?.provider).toBe('ZOOM_EXTERNAL')
    const pausedStudent = await (await studentSessions(req())).json()
    expect(pausedStudent.sessions[0]).toMatchObject({ id, canJoin: false, externalZoomBlocked: true, myAttendance: 'PRESENT' })
    expect(JSON.stringify(pausedStudent)).not.toContain(invitation)
    expect(await (await join(id)).json()).toMatchObject({ code: 'LECTURE_EXTERNAL_ZOOM_DISABLED' })
    expect(await db.lectureAttendance.findUniqueOrThrow({ where: attendanceKey })).toMatchObject({ status: 'PRESENT', confirmedAt, confirmedById: admin.id })
    expect((await db.lectureSession.findUniqueOrThrow({ where: { id } })).meetingUrl).toBe(invitation)
    const legacy = await addSession(req({ seriesId, ...slot(5), provider: 'MEET', meetingUrl: ordinary }))
    expect(legacy.status).toBe(201)
    expect((await (await join((await legacy.json()).session.id)).json()).meetingUrl).toBe(ordinary)
  })
}
