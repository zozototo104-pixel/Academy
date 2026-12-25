import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { randomBytes } from 'node:crypto'

const dbUrl = process.env.FLEXIBLE_LEARNING_TEST_DB || process.env.DATABASE_URL || ''
const parsed = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = parsed?.pathname.slice(1) || ''
const isLoopbackDb = parsed?.protocol === 'postgresql:' && parsed.hostname === '127.0.0.1' &&
  parsed.port === '5432' && !parsed.search && !parsed.hash && ['flexible_ci', 'academy_audit_browser'].includes(dbName)

const prisma = new PrismaClient({
  datasources: { db: { url: isLoopbackDb ? dbUrl : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})

const describePg = isLoopbackDb ? describe : describe.skip

describePg('Campus Student Journeys — isolated PostgreSQL persistence, permissions & deduplication', () => {
  const tag = 'journey-pg-' + randomBytes(4).toString('hex')
  const studentHumanId = tag + '-stu-human'
  const studentWaitingId = tag + '-stu-wait'
  const studentSelfId = tag + '-stu-self'
  const supervisorId = tag + '-sup'
  const otherSupervisorId = tag + '-sup2'
  const progHumanId = tag + '-prog-human'
  const progSelfId = tag + '-prog-self'
  const unitSelfId = tag + '-unit-self'
  const seriesId = tag + '-series'
  const sessionId = tag + '-session'
  let admissionHumanId = ''

  beforeAll(async () => {
    const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    if (row?.name !== dbName) throw new Error('Expected disposable loopback database')

    await prisma.user.createMany({
      data: [
        { id: studentHumanId, name: 'طالب بشري نشط', email: studentHumanId + '@example.test', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'x' },
        { id: studentWaitingId, name: 'طالب بشري منتظر', email: studentWaitingId + '@example.test', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'x' },
        { id: studentSelfId, name: 'طالب ذاتي نشط', email: studentSelfId + '@example.test', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'x' },
        { id: supervisorId, name: 'د. سامي المشرف', email: supervisorId + '@example.test', role: 'SUPERVISOR', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'x' },
        { id: otherSupervisorId, name: 'د. غير مكلف', email: otherSupervisorId + '@example.test', role: 'SUPERVISOR', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'x' },
      ],
    })

    await prisma.program.createMany({
      data: [
        { id: progHumanId, slug: progHumanId, titleAr: 'دبلوم المحاضرات البشرية', category: 'DIPLOMA', description: 'Human track', active: true, registrationStatus: 'OPEN', price: 400, semestersCount: 1, maxStudyDays: 90 },
        { id: progSelfId, slug: progSelfId, titleAr: 'دبلوم الدراسة الذاتية', category: 'DIPLOMA', description: 'Self-study track', active: true, registrationStatus: 'OPEN', price: 300, semestersCount: 1, maxStudyDays: 90 },
      ],
    })

    await prisma.enrollment.create({
      data: { userId: studentHumanId, programId: progHumanId, status: 'ACTIVE', studyMode: 'HUMAN_LECTURER', academicStartedAt: new Date(Date.now() - 86_400_000) },
    })
    await prisma.enrollment.create({
      data: { userId: studentWaitingId, programId: progHumanId, status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER' },
    })
    await prisma.enrollment.create({
      data: { userId: studentSelfId, programId: progSelfId, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', academicStartedAt: new Date(Date.now() - 86_400_000) },
    })

    const admHuman = await prisma.admissionApplication.create({
      data: {
        reference: 'REF-' + tag,
        userId: studentHumanId,
        fullName: 'طالب بشري نشط',
        email: studentHumanId + '@example.test',
        phone: '+970590000001',
        country: 'PS',
        education: 'BACHELOR',
        program: 'دبلوم المحاضرات البشرية',
        programId: progHumanId,
        status: 'SUPERVISOR_ASSIGNED',
        supervisionMode: 'HUMAN',
        supervisorId,
      },
    })
    admissionHumanId = admHuman.id

    await prisma.unit.create({
      data: {
        id: unitSelfId,
        programId: progSelfId,
        title: 'الوحدة الأولى الذاتية',
        order: 1,
        semester: 1,
        status: 'PUBLISHED',
        content: JSON.stringify([{ heading: 'مقدمة', body: 'نص الوحدة الدراسية للاختبار' }]),
      },
    })

    const now = Date.now()
    await prisma.lectureSeries.create({
      data: {
        id: seriesId,
        programId: progHumanId,
        supervisorId,
        createdById: supervisorId,
        durationMin: 60,
        title: 'سلسلة المحاضرات التجريبية',
      },
    })
    await prisma.lectureSession.create({
      data: {
        id: sessionId,
        seriesId,
        lecturerId: supervisorId,
        title: 'المحاضرة الأولى المباشرة',
        startsAt: new Date(now - 5 * 60_000),
        endsAt: new Date(now + 55 * 60_000),
        deliveryMode: 'EXTERNAL_LINK',
        provider: 'MEET',
        meetingUrl: 'https://meet.example.test/' + tag,
        status: 'SCHEDULED',
      },
    })
  })

  afterAll(async () => {
    await prisma.lectureAttendance.deleteMany({ where: { sessionId } }).catch(() => {})
    await prisma.lectureSession.deleteMany({ where: { id: sessionId } }).catch(() => {})
    await prisma.lectureSeries.deleteMany({ where: { id: seriesId } }).catch(() => {})
    await prisma.supervisorChannelMessage.deleteMany({ where: { admissionId: admissionHumanId } }).catch(() => {})
    await prisma.unit.deleteMany({ where: { id: unitSelfId } }).catch(() => {})
    await prisma.notification.deleteMany({ where: { userId: { in: [studentHumanId, studentWaitingId, studentSelfId, supervisorId, otherSupervisorId] } } }).catch(() => {})
    await prisma.admissionApplication.deleteMany({ where: { id: admissionHumanId } }).catch(() => {})
    await prisma.enrollment.deleteMany({ where: { userId: { in: [studentHumanId, studentWaitingId, studentSelfId] } } }).catch(() => {})
    await prisma.program.deleteMany({ where: { id: { in: [progHumanId, progSelfId] } } }).catch(() => {})
    await prisma.user.deleteMany({ where: { id: { in: [studentHumanId, studentWaitingId, studentSelfId, supervisorId, otherSupervisorId] } } }).catch(() => {})
    await prisma.$disconnect()
  })

  test('Journey 1: official lecture join records JOINED (not PRESENT), rejects waiting/self students, and supervisor PATCH confirms PRESENT without duplicates', async () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      import { PrismaClient } from '@prisma/client'

      const db = new PrismaClient({ datasources: { db: { url: ${JSON.stringify(dbUrl)} } } })
      let actor = null
      mock.module('@/lib/db', () => ({ db }))
      mock.module('@/lib/auth', () => ({
        requireUser: async () => { if (!actor) throw new Error('UNAUTHORIZED'); return actor },
        getCurrentUser: async () => actor,
      }))
      mock.module('@/lib/lectures/config', () => ({
        isLecturesEnabled: () => true,
        isLecturesEnabledForProgram: () => true,
        isExternalLectureZoomBlocked: () => false,
        externalLectureZoomDisabled: () => false,
        getZoomSdkConfig: () => null,
      }))

      const joinRoute = await import('./src/app/api/my/lectures/[sessionId]/join/route')
      const attendanceRoute = await import('./src/app/api/admin/lectures/sessions/[id]/attendance/route')

      // 1. Waiting human student and self-study student are denied joining the active human session
      for (const id of [${JSON.stringify(studentWaitingId)}, ${JSON.stringify(studentSelfId)}]) {
        actor = { id, role: 'STUDENT', name: 'Denied', email: id + '@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
        const res = await joinRoute.POST(
          new NextRequest('http://127.0.0.1/api/my/lectures/${sessionId}/join', { method: 'POST' }),
          { params: Promise.resolve({ sessionId: ${JSON.stringify(sessionId)} }) },
        )
        assert.ok(res.status === 403 || res.status === 404)
      }

      // 2. Active human student joins twice -> single JOINED row, never PRESENT
      actor = { id: ${JSON.stringify(studentHumanId)}, role: 'STUDENT', name: 'طالب بشري نشط', email: 'h@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const j1 = await joinRoute.POST(
        new NextRequest('http://127.0.0.1/api/my/lectures/${sessionId}/join', { method: 'POST' }),
        { params: Promise.resolve({ sessionId: ${JSON.stringify(sessionId)} }) },
      )
      assert.equal(j1.status, 200)
      const j2 = await joinRoute.POST(
        new NextRequest('http://127.0.0.1/api/my/lectures/${sessionId}/join', { method: 'POST' }),
        { params: Promise.resolve({ sessionId: ${JSON.stringify(sessionId)} }) },
      )
      assert.equal(j2.status, 200)
      const rowsAfterJoin = await db.lectureAttendance.findMany({ where: { sessionId: ${JSON.stringify(sessionId)} } })
      assert.equal(rowsAfterJoin.length, 1)
      assert.equal(rowsAfterJoin[0].status, 'JOINED')
      assert.equal(rowsAfterJoin[0].confirmedAt, null)

      // 3. Unassigned supervisor is rejected from confirming attendance
      actor = { id: ${JSON.stringify(otherSupervisorId)}, role: 'SUPERVISOR', name: 'د. غير مكلف', email: 's2@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const deniedPatch = await attendanceRoute.PATCH(
        new NextRequest('http://127.0.0.1/api/admin/lectures/sessions/${sessionId}/attendance', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: ${JSON.stringify(studentHumanId)}, status: 'PRESENT' }),
        }),
        { params: Promise.resolve({ id: ${JSON.stringify(sessionId)} }) },
      )
      assert.equal(deniedPatch.status, 403)

      // 4. Assigned supervisor confirms PRESENT -> persisted, and a subsequent student rejoin NEVER overwrites PRESENT
      actor = { id: ${JSON.stringify(supervisorId)}, role: 'SUPERVISOR', name: 'د. سامي المشرف', email: 's1@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const okPatch = await attendanceRoute.PATCH(
        new NextRequest('http://127.0.0.1/api/admin/lectures/sessions/${sessionId}/attendance', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: ${JSON.stringify(studentHumanId)}, status: 'PRESENT' }),
        }),
        { params: Promise.resolve({ id: ${JSON.stringify(sessionId)} }) },
      )
      assert.equal(okPatch.status, 200)

      actor = { id: ${JSON.stringify(studentHumanId)}, role: 'STUDENT', name: 'طالب بشري نشط', email: 'h@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const j3 = await joinRoute.POST(
        new NextRequest('http://127.0.0.1/api/my/lectures/${sessionId}/join', { method: 'POST' }),
        { params: Promise.resolve({ sessionId: ${JSON.stringify(sessionId)} }) },
      )
      assert.equal(j3.status, 200)
      const finalRows = await db.lectureAttendance.findMany({ where: { sessionId: ${JSON.stringify(sessionId)} } })
      assert.equal(finalRows.length, 1)
      assert.equal(finalRows[0].status, 'PRESENT')
      assert.ok(finalRows[0].confirmedAt)
      await db.$disconnect()
    `], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dbUrl }, stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    expect(result.exitCode).toBe(0)
  })

  test('Journey 3: supervisor meeting request persists once and deduplicates rapid retries in real PostgreSQL', async () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      import { PrismaClient } from '@prisma/client'

      const db = new PrismaClient({ datasources: { db: { url: ${JSON.stringify(dbUrl)} } } })
      let actor = { id: ${JSON.stringify(studentHumanId)}, role: 'STUDENT', name: 'طالب بشري نشط', email: 'h@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      mock.module('@/lib/db', () => ({ db }))
      mock.module('@/lib/auth', () => ({
        requireUser: async () => actor,
        getCurrentUser: async () => actor,
      }))
      mock.module('@/lib/supervisor-thread-ai', () => ({ generateSupervisorThreadReply: async () => null }))

      const msgRoute = await import('./src/app/api/supervisor/messages/route')
      const content = 'طلب لقاء إشرافي · مراجعة جدول المحاضرات ' + ${JSON.stringify(tag)}

      // Wrong supervisor ID rejected with 409
      const wrongSup = await msgRoute.POST(new NextRequest('http://127.0.0.1/api/supervisor/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ admissionId: ${JSON.stringify(admissionHumanId)}, meetingSupervisorId: ${JSON.stringify(otherSupervisorId)}, audience: 'HUMAN', mode: 'TEXT', content }),
      }))
      assert.equal(wrongSup.status, 409)

      // Valid request persisted once; immediate retry returns duplicate:true with zero duplicate DB rows
      const first = await msgRoute.POST(new NextRequest('http://127.0.0.1/api/supervisor/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ admissionId: ${JSON.stringify(admissionHumanId)}, meetingSupervisorId: ${JSON.stringify(supervisorId)}, audience: 'HUMAN', mode: 'TEXT', content }),
      }))
      assert.equal(first.status, 200)
      const firstBody = await first.json()
      const retry = await msgRoute.POST(new NextRequest('http://127.0.0.1/api/supervisor/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ admissionId: ${JSON.stringify(admissionHumanId)}, meetingSupervisorId: ${JSON.stringify(supervisorId)}, audience: 'HUMAN', mode: 'TEXT', content }),
      }))
      assert.equal(retry.status, 200)
      const retryBody = await retry.json()
      assert.equal(retryBody.duplicate, true)
      assert.equal(retryBody.message.id, firstBody.message.id)

      const count = await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } })
      assert.equal(count, 1)

      // Cross-account read denied
      actor = { id: ${JSON.stringify(studentSelfId)}, role: 'STUDENT', name: 'طالب آخر', email: 'o@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const crossRead = await msgRoute.GET(new NextRequest('http://127.0.0.1/api/supervisor/messages?admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=SUPERVISION'))
      assert.equal(crossRead.status, 403)
      await db.$disconnect()
    `], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dbUrl }, stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    expect(result.exitCode).toBe(0)
  })

  test('Journey 2: self-study unit completion persists idempotently and denies non-enrolled student', async () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      import { PrismaClient } from '@prisma/client'

      const db = new PrismaClient({ datasources: { db: { url: ${JSON.stringify(dbUrl)} } } })
      let actor = { id: ${JSON.stringify(studentHumanId)}, role: 'STUDENT', name: 'غير مسجل', email: 'h@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      mock.module('@/lib/db', () => ({ db }))
      mock.module('@/lib/auth', () => ({
        requireUser: async () => actor,
        getCurrentUser: async () => actor,
      }))

      const progressRoute = await import('./src/app/api/progress/route')
      const denied = await progressRoute.POST(new NextRequest('http://127.0.0.1/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ programId: ${JSON.stringify(progSelfId)}, unitId: ${JSON.stringify(unitSelfId)} }),
      }))
      assert.equal(denied.status, 403)

      actor = { id: ${JSON.stringify(studentSelfId)}, role: 'STUDENT', name: 'طالب ذاتي نشط', email: 's@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const p1 = await progressRoute.POST(new NextRequest('http://127.0.0.1/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ programId: ${JSON.stringify(progSelfId)}, unitId: ${JSON.stringify(unitSelfId)} }),
      }))
      assert.equal(p1.status, 200)
      const p2 = await progressRoute.POST(new NextRequest('http://127.0.0.1/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ programId: ${JSON.stringify(progSelfId)}, unitId: ${JSON.stringify(unitSelfId)} }),
      }))
      assert.equal(p2.status, 200)
      const enrollment = await db.enrollment.findUnique({
        where: { userId_programId: { userId: ${JSON.stringify(studentSelfId)}, programId: ${JSON.stringify(progSelfId)} } },
        select: { completedUnits: true },
      })
      const completed = JSON.parse(enrollment?.completedUnits || '[]')
      assert.deepEqual(completed, [${JSON.stringify(unitSelfId)}])
      await db.$disconnect()
    `], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dbUrl }, stderr: 'pipe' })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    expect(result.exitCode).toBe(0)
  })
})
