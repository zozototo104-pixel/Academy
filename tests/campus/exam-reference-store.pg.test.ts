import { expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { loadCampusExamReference, pruneCampusExamReferences, storeCampusExamReference } from '../../src/lib/campus-exam-reference-store'

const enabled = process.env.AACT_EXAM_REFERENCE_PG_PROOF === '1'
const integration = enabled ? test : test.skip

for (const timezone of ['UTC', 'Europe/Athens']) integration(
  'opaque references enforce session, scope and expiry with PostgreSQL timezone '+timezone, async () => {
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
    await db.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ timezone: string }[]>`SELECT set_config('TimeZone', ${timezone}, true) AS timezone`
      expect(row?.timezone).toBe(timezone)
      await tx.user.create({ data: { id: user, name: 'Fixture student', email: tag + '@example.test',
        password: 'not-a-login-fixture', emailVerifiedAt: new Date(now) } })
      await tx.session.createMany({ data: [session, otherSession].map(id => ({ id, userId: user, token: id, expiresAt: new Date(now + 3_600_000) })) })

      const handle = await storeCampusExamReference(tx, snapshot, now)
      expect(handle).toMatch(/^[0-9a-f-]{36}$/)
      expect(await loadCampusExamReference(tx, scope, handle, now+1)).toEqual(snapshot)
      for (const change of [{ actorId: 'another-student' }, { sessionId: otherSession }, { conversationId: 'another-conversation' },
        { desk: 'reception' }, { programId: 'another-program' }]) {
        expect(await loadCampusExamReference(tx, { ...scope, ...change }, handle, now+1)).toBeNull()
      }
      expect(await storeCampusExamReference(tx, { ...snapshot, scope: { ...scope, actorId: 'wrong' } }, now)).toBeNull()
      expect(await loadCampusExamReference(tx, scope, 'unexpected raw exam id', now)).toBeNull()

      await tx.user.update({ where: { id: user }, data: { status: 'DISABLED' } })
      expect(await loadCampusExamReference(tx, scope, handle, now+1)).toBeNull()
      expect(await storeCampusExamReference(tx, snapshot, now+1)).toBeNull()
      await tx.user.update({ where: { id: user }, data: { status: 'ACTIVE' } })
      expect(await loadCampusExamReference(tx, scope, handle, now+900_000)).toBeNull()

      const other = { ...scope, conversationId: 'separate-chat' }
      const retained = await storeCampusExamReference(tx, { ...snapshot, scope: other, shownAt: now+899_999 }, now+899_999)
      await pruneCampusExamReferences(tx, new Date(now+900_000))
      expect(await tx.campusExamReference.count({ where: { sessionId: session } })).toBe(1)
      expect((await loadCampusExamReference(tx, other, retained, now+900_000))?.references).toEqual(snapshot.references)
      await tx.session.delete({ where: { id: session } })
      expect(await tx.campusExamReference.count({ where: { sessionId: session } })).toBe(0)
      await tx.user.delete({ where: { id: user } })
    })
  } finally {
    await db.$disconnect()
  }
})
