import { expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

const url = process.env.CAMPUS_MEETINGS_TEST_DB
test.skipIf(!url)('personal calendars limit meetings, not invite rows, and preserve distinct simultaneous events', async () => {
  const target = new URL(url!)
  if (target.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' ||
      target.port !== '5432' || target.pathname !== '/flexible_ci') throw Error('Expected local disposable flexible_ci')
  const db = new PrismaClient({ datasources: { db: { url } } })
  const owner = crypto.randomUUID()
  const now = new Date()
  const time = (minutes: number) => new Date(+now + minutes * 60000)
  mock.module('@/lib/campus-membership', () => ({ meetingAllowed: async () => false }))
  mock.module('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: owner, status: 'ACTIVE', role: 'VISITOR' }) }))
  mock.module('@/lib/db', () => ({ db }))
  const { readCampusMeetingFacts } = await import('../../src/lib/campus-meeting-facts')
  const { accountMeetings } = await import('../../src/lib/account-meetings')
  const add = async (title: string, start: number, copies = 1, user = owner, revoked = false, expired = false) => {
    return db.adminMeeting.create({ data: {
      title, startsAt: time(start), endsAt: time(start + 30), createdById: owner,
      invites: { create: Array.from({ length: copies }, () => ({
        inviteeName: 'QA', claimedByUserId: user, tokenHash: crypto.randomUUID(),
        expiresAt: time(expired ? -10 : 500), revokedAt: revoked ? now : null,
      })) },
    } })
  }
  try {
    await add('other', 1, 1, owner + '-other')
    await add('expired', 2, 1, owner, false, true)
    await add('revoked', 3, 1, owner, true)
    const first = await add('first', 10, 105)
    await add('same', 20)
    await add('same', 20)
    const read = async () => {
      const result = await readCampusMeetingFacts(undefined, 'personal')
      if (result.status !== 'ok' || !result.personal) throw Error('Missing calendar')
      return result.personal
    }
    const calendar = await read()
    expect(calendar.meetings.map(m => m.title)).toEqual(['first', 'same', 'same'])
    expect(calendar.truncated).toBe(false)
    expect(JSON.stringify(calendar)).not.toContain(first.id)
    for (const horizon of [undefined, time(60)]) {
      const rows = await accountMeetings(owner, now, horizon)
      expect(rows).toHaveLength(3)
      expect(new Set(rows.map(r => r.meeting.id)).size).toBe(3)
    }
    for (let i = 0; i < 9; i++) await add('next-' + i, 30 + i)
    expect((await read()).truncated).toBe(false)
    await add('last', 50)
    const limited = await read()
    expect(limited.truncated).toBe(true)
    expect(limited.meetings).toHaveLength(12)
    expect(limited.meetings.at(-1)?.title).toBe('next-8')
  } finally {
    await db.adminMeeting.deleteMany({ where: { createdById: owner } })
    await db.$disconnect()
  }
})
