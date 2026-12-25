import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { randomBytes } from 'node:crypto'

const dbUrl = process.env.FLEXIBLE_LEARNING_TEST_DB || process.env.DATABASE_URL || ''
const parsed = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = parsed?.pathname.slice(1) || ''
const isLoopbackDb = parsed?.protocol === 'postgresql:' && parsed.hostname === '127.0.0.1' &&
  parsed.port === '5432' && !parsed.search && !parsed.hash &&
  ['flexible_ci', 'academy_audit_browser', 'academy_campus_student_journey'].includes(dbName)

// The generic CI/unit suite does not provision PostgreSQL. The dedicated
// disposable-database job explicitly requires this suite and checks 3/3 passes.
const pgRequired = process.env.CAMPUS_STUDENT_JOURNEY_PG_REQUIRED === '1'
if (pgRequired && !isLoopbackDb) {
  throw new Error('Campus student journey PostgreSQL tests require a disposable loopback PostgreSQL database and must not skip in CI')
}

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

  test('Journey 3: atomic PK retry key handles concurrent requests, lost-response replay, supervisor change, and intentional duplicate with new key in real PostgreSQL', async () => {
    const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      import { NextRequest } from 'next/server'
      import { PrismaClient } from '@prisma/client'

      const db = new PrismaClient({ datasources: { db: { url: ${JSON.stringify(dbUrl)} } } })
      let actor = { id: ${JSON.stringify(studentHumanId)}, role: 'STUDENT', name: 'طالب بشري نشط', email: 'h@example.test', status: 'ACTIVE', emailVerifiedAt: new Date() }
      const notified = []
      mock.module('@/lib/db', () => ({ db }))
      mock.module('@/lib/auth', () => ({
        requireUser: async () => actor,
        getCurrentUser: async () => actor,
      }))
      mock.module('@/lib/notify', () => ({
        notify: async (userId, type, title) => { notified.push({ userId, type, title }) },
        notifyAdmins: async () => { notified.push({ userId: 'ADMIN' }) },
      }))
      mock.module('@/lib/supervisor-thread-ai', () => ({ generateSupervisorThreadReply: async () => null }))

      const msgRoute = await import('./src/app/api/supervisor/messages/route')
      const content = 'طلب لقاء إشرافي · مراجعة جدول المحاضرات ' + ${JSON.stringify(tag)}
      const key1 = 'pg-retry-key-1-' + ${JSON.stringify(tag)}
      const key2 = 'pg-retry-key-2-' + ${JSON.stringify(tag)}
      const post = (body) => msgRoute.POST(new NextRequest('http://127.0.0.1/api/supervisor/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))

      // Wrong supervisor ID rejected with 409 (zero writes, zero notifications)
      const wrongSup = await post({
        admissionId: ${JSON.stringify(admissionHumanId)},
        meetingSupervisorId: ${JSON.stringify(otherSupervisorId)},
        requestKey: key1,
        audience: 'HUMAN',
        mode: 'TEXT',
        content,
      })
      assert.equal(wrongSup.status, 409)
      assert.equal(notified.length, 0)

      // 1) Two CONCURRENT requests with the SAME requestKey hit real PostgreSQL PK atomicity:
      //    a two-party barrier holds both real PG transactions right after findUnique so BOTH
      //    execute INSERT with the identical deterministic PK simultaneously, proving real PG P2002 recovery.
      let barrierArrived = 0
      let releaseBarrier
      const barrier = new Promise(resolve => { releaseBarrier = resolve })
      let pgUniqueViolations = 0
      const origTx = db.$transaction.bind(db)
      let armedBarrier = true
      db.$transaction = (fn, opts) => origTx(async tx => {
        if (!armedBarrier) return fn(tx)
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === 'supervisorChannelMessage') {
              return new Proxy(target.supervisorChannelMessage, {
                get(mTarget, mProp, mRec) {
                  if (mProp === 'findUnique') {
                    return async (...args) => {
                      const res = await mTarget.findUnique(...args)
                      if (armedBarrier && res === null) {
                        barrierArrived++
                        if (barrierArrived === 2) {
                          armedBarrier = false
                          releaseBarrier()
                        } else {
                          await barrier
                        }
                      }
                      return res
                    }
                  }
                  if (mProp === 'create') {
                    return async (...args) => {
                      try {
                        return await mTarget.create(...args)
                      } catch (e) {
                        if (e?.code === 'P2002' || e?.code === '23505') pgUniqueViolations++
                        throw e
                      }
                    }
                  }
                  return Reflect.get(mTarget, mProp, mRec)
                },
              })
            }
            return Reflect.get(target, prop, receiver)
          },
        })
        return fn(wrappedTx)
      }, opts)

      const [c1, c2] = await Promise.all([
        post({ admissionId: ${JSON.stringify(admissionHumanId)}, meetingSupervisorId: ${JSON.stringify(supervisorId)}, requestKey: key1, audience: 'HUMAN', mode: 'TEXT', content }),
        post({ admissionId: ${JSON.stringify(admissionHumanId)}, meetingSupervisorId: ${JSON.stringify(supervisorId)}, requestKey: key1, audience: 'HUMAN', mode: 'TEXT', content }),
      ])
      db.$transaction = origTx
      assert.equal(pgUniqueViolations, 1, 'Expected real PostgreSQL PRIMARY KEY conflict (P2002) under simultaneous insert')
      assert.equal(c1.status, 200)
      assert.equal(c2.status, 200)
      const b1 = await c1.json()
      const b2 = await c2.json()
      assert.equal(b1.ok, true)
      assert.equal(b2.ok, true)
      assert.equal(b1.message.id, b2.message.id)
      assert.equal([Boolean(b1.duplicate), Boolean(b2.duplicate)].filter(Boolean).length, 1)
      assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } }), 1)
      assert.equal(notified.length, 1)
      assert.equal(notified[0].userId, ${JSON.stringify(supervisorId)})

      // 2) Lost-response sequential retry with the SAME requestKey returns duplicate:true without writing/notifying
      const replay = await post({
        admissionId: ${JSON.stringify(admissionHumanId)},
        meetingSupervisorId: ${JSON.stringify(supervisorId)},
        requestKey: key1,
        audience: 'HUMAN',
        mode: 'TEXT',
        content,
      })
      assert.equal(replay.status, 200)
      const replayBody = await replay.json()
      assert.equal(replayBody.duplicate, true)
      assert.equal(replayBody.message.id, b1.message.id)
      assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } }), 1)
      assert.equal(notified.length, 1)

      // Reusing SAME requestKey with DIFFERENT content is rejected with 409
      const mismatch = await post({
        admissionId: ${JSON.stringify(admissionHumanId)},
        meetingSupervisorId: ${JSON.stringify(supervisorId)},
        requestKey: key1,
        audience: 'HUMAN',
        mode: 'TEXT',
        content: content + ' (محتوى مختلف)',
      })
      assert.equal(mismatch.status, 409)
      assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)} } }), 1)
      assert.equal(notified.length, 1)

      // 3) Intentional identical content with a DIFFERENT requestKey (immediately) is ALLOWED and creates a new row
      const intentional = await post({
        admissionId: ${JSON.stringify(admissionHumanId)},
        meetingSupervisorId: ${JSON.stringify(supervisorId)},
        requestKey: key2,
        audience: 'HUMAN',
        mode: 'TEXT',
        content,
      })
      assert.equal(intentional.status, 200)
      const intentionalBody = await intentional.json()
      assert.equal(intentionalBody.ok, true)
      assert.equal(intentionalBody.duplicate, undefined)
      assert.notEqual(intentionalBody.message.id, b1.message.id)
      assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } }), 2)
      assert.equal(notified.length, 2)

      // 4) Supervisor changed in PostgreSQL: retry for old supervisor fails with 409;
      //    confirmed send to new supervisor binds to new supervisorId with distinct PK
      await db.admissionApplication.update({
        where: { id: ${JSON.stringify(admissionHumanId)} },
        data: { supervisorId: ${JSON.stringify(otherSupervisorId)} },
      })
      try {
        const staleRetry = await post({
          admissionId: ${JSON.stringify(admissionHumanId)},
          meetingSupervisorId: ${JSON.stringify(supervisorId)},
          requestKey: key1,
          audience: 'HUMAN',
          mode: 'TEXT',
          content,
        })
        assert.equal(staleRetry.status, 409)
        assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } }), 2)
        assert.equal(notified.length, 2)

        const newSupSend = await post({
          admissionId: ${JSON.stringify(admissionHumanId)},
          meetingSupervisorId: ${JSON.stringify(otherSupervisorId)},
          requestKey: key1,
          audience: 'HUMAN',
          mode: 'TEXT',
          content,
        })
        assert.equal(newSupSend.status, 200)
        const newSupBody = await newSupSend.json()
        assert.equal(newSupBody.duplicate, undefined)
        assert.notEqual(newSupBody.message.id, b1.message.id)
        assert.equal(newSupBody.message.supervisorId, ${JSON.stringify(otherSupervisorId)})
        assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, content } }), 3)
        assert.equal(notified.length, 3)
        assert.equal(notified[2].userId, ${JSON.stringify(otherSupervisorId)})
      } finally {
        await db.admissionApplication.update({
          where: { id: ${JSON.stringify(admissionHumanId)} },
          data: { supervisorId: ${JSON.stringify(supervisorId)} },
        })
      }

      // 5) Two-window identical message isolation + official verifiedMessageId GET recovery in real PostgreSQL
      const get = (qs) => msgRoute.GET(new NextRequest('http://127.0.0.1/api/supervisor/messages?' + qs))
      const savedLookup = await (await get('admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=SUPERVISION&requestKey=' + encodeURIComponent(key1) + '&meetingSupervisorId=' + encodeURIComponent(${JSON.stringify(supervisorId)}))).json()
      assert.equal(savedLookup.matchedMessage?.id, b1.message.id)
      assert.equal(savedLookup.matchedMessage?.id, savedLookup.verifiedMessageId)
      const unsavedWindowLookup = await (await get('admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=SUPERVISION&requestKey=' + encodeURIComponent('pg-unsaved-win-' + ${JSON.stringify(tag)}) + '&meetingSupervisorId=' + encodeURIComponent(${JSON.stringify(supervisorId)}))).json()
      assert.equal(unsavedWindowLookup.matchedMessage, null)

      // 6) ADMIN scope: concurrent identical requestKey -> 1 row + 1 admin alert; different key with same text -> 2nd row; unsaved window -> matchedMessage: null
      const adminText = 'استفسار إداري متطابق ' + ${JSON.stringify(tag)}
      const adminKeyA = 'pg-adm-a-' + ${JSON.stringify(tag)}
      const adminKeyB = 'pg-adm-b-' + ${JSON.stringify(tag)}
      const adminAlertsBefore = notified.filter(n => n.userId === 'ADMIN').length
      const [a1, a2] = await Promise.all([
        post({ admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText, requestKey: adminKeyA }),
        post({ admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText, requestKey: adminKeyA }),
      ])
      assert.equal(a1.status, 200)
      assert.equal(a2.status, 200)
      const ab1 = await a1.json()
      const ab2 = await a2.json()
      assert.equal(ab1.message.id, ab2.message.id)
      assert.equal([Boolean(ab1.duplicate), Boolean(ab2.duplicate)].filter(Boolean).length, 1)
      assert.equal(notified.filter(n => n.userId === 'ADMIN').length, adminAlertsBefore + 1)
      const adminUnsaved = await (await get('admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=ADMIN&requestKey=' + encodeURIComponent(adminKeyB))).json()
      assert.equal(adminUnsaved.matchedMessage, null)
      const adminSaved = await (await get('admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=ADMIN&requestKey=' + encodeURIComponent(adminKeyA))).json()
      assert.equal(adminSaved.matchedMessage?.id, ab1.message.id)
      // Admin messages are not addressed to an academic supervisor.
      // Reassignment after commit must not turn a lost-response retry
      // into a conflict or a duplicate notification.
      await db.admissionApplication.update({
        where: { id: ${JSON.stringify(admissionHumanId)} },
        data: { supervisorId: ${JSON.stringify(otherSupervisorId)} },
      })
      try {
        const adminReplay = await post({ admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText, requestKey: adminKeyA })
        assert.equal(adminReplay.status, 200)
        const replayed = await adminReplay.json()
        assert.equal(replayed.duplicate, true)
        assert.equal(replayed.message.id, ab1.message.id)
        assert.equal(notified.filter(n => n.userId === 'ADMIN').length, adminAlertsBefore + 1)
        assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText } }), 1)
        const changedAdminContent = await post({ admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText + ' مختلف', requestKey: adminKeyA })
        assert.equal(changedAdminContent.status, 409)
      } finally {
        await db.admissionApplication.update({
          where: { id: ${JSON.stringify(admissionHumanId)} },
          data: { supervisorId: ${JSON.stringify(supervisorId)} },
        })
      }
      const adminIntentional = await post({ admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText, requestKey: adminKeyB })
      assert.equal(adminIntentional.status, 200)
      const abIntentional = await adminIntentional.json()
      assert.notEqual(abIntentional.message.id, ab1.message.id)
      assert.equal(await db.supervisorChannelMessage.count({ where: { admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'ADMIN', content: adminText } }), 2)

      // 7) VOICE message in real PostgreSQL: exact replay deduplicates, audio mismatch 409, official ID recovery works
      const voiceKey = 'pg-voice-1-' + ${JSON.stringify(tag)}
      const v1 = await post({
        admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'UklGR_VOICE_1', audioMime: 'audio/webm', requestKey: voiceKey,
      })
      assert.equal(v1.status, 200)
      const vb1 = await v1.json()
      const vReplay = await post({
        admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'UklGR_VOICE_1', audioMime: 'audio/webm', requestKey: voiceKey,
      })
      assert.equal(vReplay.status, 200)
      assert.equal((await vReplay.json()).duplicate, true)
      const vMismatch = await post({
        admissionId: ${JSON.stringify(admissionHumanId)}, scope: 'SUPERVISION', audience: 'HUMAN', mode: 'VOICE',
        content: 'ملاحظة صوتية من الطالب', audioData: 'UklGR_VOICE_OTHER', audioMime: 'audio/webm', requestKey: voiceKey,
      })
      assert.equal(vMismatch.status, 409)
      const voiceLookup = await (await get('admissionId=' + encodeURIComponent(${JSON.stringify(admissionHumanId)}) + '&scope=SUPERVISION&requestKey=' + encodeURIComponent(voiceKey))).json()
      assert.equal(voiceLookup.matchedMessage?.id, vb1.message.id)
      assert.equal(voiceLookup.matchedMessage?.mode, 'VOICE')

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
