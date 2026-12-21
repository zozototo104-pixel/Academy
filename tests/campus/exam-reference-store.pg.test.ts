import { expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { loadCampusExamReference, pruneCampusExamReferences, storeCampusExamReference } from '../../src/lib/campus-exam-reference-store'

const enabled = process.env.AACT_EXAM_REFERENCE_PG_PROOF === '1'
const integration = enabled ? test : test.skip

integration('opaque exam references require the active verified session and expire without affecting another conversation', async () => {
  const url = new URL(process.env.FLEXIBLE_LEARNING_TEST_DB || 'about:blank')
  if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.port !== '5432' || url.pathname !== '/flexible_ci') {
    throw new Error('The exam reference test requires loopback flexible_ci')
  }
  const db = new PrismaClient({ datasources: { db: { url: url.toString() } } })
  const tag = 'campus-exam-ref-' + randomUUID()
  const user = tag + '-student'
  const session = tag + '-session'
  const otherSession = tag + '-other'
  const now = Date.now()
  const scope = { actorId: user, sessionId: session, conversationId: 'synthetic-chat', programId: 'synthetic-program', desk: 'exams-appeals' }
  const snapshot = { scope, shownAt: now, references: [{ key: 'B', kind: 'UNIT' as const }] }
  try {
    await db.user.create({ data: { id: user, name: 'Fixture student', email: tag + '@example.test',
      password: 'not-a-login-fixture', emailVerifiedAt: new Date(now) } })
    await db.session.createMany({ data: [session, otherSession].map(id => ({ id, userId: user, token: id, expiresAt: new Date(now + 3_600_000) })) })

    const handle = await storeCampusExamReference(db, snapshot, now)
    expect(handle).toMatch(/^[0-9a-f-]{36}$/)
    expect(await loadCampusExamReference(db, scope, handle, now+1)).toEqual(snapshot)
    for (const change of [{ actorId: 'another-student' }, { sessionId: otherSession }, { conversationId: 'another-conversation' },
      { desk: 'reception' }, { programId: 'another-program' }]) {
      expect(await loadCampusExamReference(db, { ...scope, ...change }, handle, now+1)).toBeNull()
    }
    expect(await storeCampusExamReference(db, { ...snapshot, scope: { ...scope, actorId: 'wrong' } }, now)).toBeNull()
    expect(await loadCampusExamReference(db, scope, 'unexpected raw exam id', now)).toBeNull()

    await db.user.update({ where: { id: user }, data: { status: 'DISABLED' } })
    expect(await loadCampusExamReference(db, scope, handle, now+1)).toBeNull()
    expect(await storeCampusExamReference(db, snapshot, now+1)).toBeNull()
    await db.user.update({ where: { id: user }, data: { status: 'ACTIVE' } })
    expect(await loadCampusExamReference(db, scope, handle, now+900_000)).toBeNull()

    const other = { ...scope, conversationId: 'separate-chat' }
    const retained = await storeCampusExamReference(db, { ...snapshot, scope: other, shownAt: now+899_999 }, now+899_999)
    await pruneCampusExamReferences(db, new Date(now+900_000))
    expect(await db.campusExamReference.count({ where: { sessionId: session } })).toBe(1)
    expect((await loadCampusExamReference(db, other, retained, now+900_000))?.references).toEqual(snapshot.references)
    await db.session.delete({ where: { id: session } })
    expect(await db.campusExamReference.count({ where: { sessionId: session } })).toBe(0)
  } finally {
    await db.user.deleteMany({ where: { id: user } })
    await db.$disconnect()
  }
})
