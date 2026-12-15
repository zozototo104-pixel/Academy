import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const settings = new Map<string, string>()
const oldCronSecret = process.env.CRON_SECRET
const assignment = {
  id: 'fixture-assignment',
  reviewerId: 'fixture-reviewer',
  reviewer: { name: 'Reviewer', email: 'reviewer@example.test' },
  submission: { title: 'Fixture paper' },
  submissionRevision: 2,
  expiresAt: new Date(0),
  reminderSentAt: null as Date | null,
}
let providerCalls = 0
let providerOutcome: 'SENT' | 'RETRYABLE' | 'THROW' = 'SENT'
let failMarker = false
let failLedgerCheckpoint = false

mock.module('@/lib/db', () => ({ db: {
  $executeRaw: async () => 1,
  setting: {
    findUnique: async ({ where }: { where: { key: string } }) => {
      const value = settings.get(where.key)
      return value === undefined ? null : { value }
    },
    createMany: async ({ data }: { data: Array<{ key: string; value: string }> }) => {
      const [{ key, value }] = data
      if (settings.has(key)) return { count: 0 }
      settings.set(key, value)
      return { count: 1 }
    },
    updateMany: async ({ where, data }: { where: { key: string; value: string }; data: { value: string } }) => {
      if (failLedgerCheckpoint && JSON.parse(data.value).status === 'SENT') throw new Error('injected ledger checkpoint failure')
      if (settings.get(where.key) !== where.value) return { count: 0 }
      settings.set(where.key, data.value)
      return { count: 1 }
    },
    deleteMany: async () => ({ count: 0 }),
  },
  academicResearcherProfile: { findMany: async () => [] },
  user: { findMany: async () => [] },
  academicResearchReviewAssignment: {
    findMany: async ({ where }: { where: { expiresAt: { lte: Date } } }) =>
      where.expiresAt.lte >= assignment.expiresAt && !assignment.reminderSentAt ? [assignment] : [],
    findFirst: async () => assignment.reminderSentAt ? null : assignment,
    updateMany: async ({ data }: { data: { reminderSentAt: Date } }) => {
      if (failMarker) throw new Error('injected assignment marker failure')
      assignment.reminderSentAt = data.reminderSentAt
      return { count: 1 }
    },
  },
} }))
mock.module('@/lib/mailer', () => ({
  emailResearchReviewerReminder: async () => {
    providerCalls += 1
    if (providerOutcome === 'THROW') throw new Error('injected ambiguous transport outcome')
    return providerOutcome
  },
}))
const { GET } = await import('@/app/api/cron/academic-research-reminders/route')
const run = () => GET(new NextRequest('http://localhost/api/cron/academic-research-reminders', {
  headers: { authorization: 'Bearer local-reviewer-reminder-fixture' },
}))

beforeEach(() => {
  process.env.CRON_SECRET = 'local-reviewer-reminder-fixture'
  settings.clear()
  assignment.expiresAt = new Date(Date.now() + 3 * 86400_000)
  assignment.reminderSentAt = null
  providerCalls = 0
  failMarker = false
  failLedgerCheckpoint = false
  providerOutcome = 'SENT'
})
afterAll(() => {
  if (oldCronSecret === undefined) delete process.env.CRON_SECRET
  else process.env.CRON_SECRET = oldCronSecret
})

test('accepted reviewer reminder and failed assignment timestamp reconcile without another mail', async () => {
  failMarker = true
  expect((await run()).status).toBe(500)
  expect(assignment.reminderSentAt).toBeNull()
  expect(providerCalls).toBe(1)
  failMarker = false
  const repaired = await (await run()).json()
  expect(repaired.sentReviewerReminders).toBe(0)
  expect(repaired.reconciledReviewerReminders).toBe(1)
  expect(assignment.reminderSentAt).toBeInstanceOf(Date)
  expect(providerCalls).toBe(1)
})

test('an interrupted acceptance checkpoint remains unconfirmed after lease age and is never resent', async () => {
  failLedgerCheckpoint = true
  expect((await (await run()).json()).uncertainReviewerReminders).toBe(1)
  expect(assignment.reminderSentAt).toBeNull()
  expect(providerCalls).toBe(1)
  failLedgerCheckpoint = false
  for (const [key, raw] of settings) {
    settings.set(key, JSON.stringify({ ...JSON.parse(raw), at: new Date(Date.now() - 11 * 60_000).toISOString() }))
  }
  expect((await (await run()).json()).uncertainReviewerReminders).toBe(1)
  expect(providerCalls).toBe(1)
})

test('confirmed rejection can retry; a thrown ambiguous delivery cannot', async () => {
  providerOutcome = 'RETRYABLE'
  expect((await (await run()).json()).failedReviewerReminders).toBe(1)
  expect(assignment.reminderSentAt).toBeNull()
  providerOutcome = 'THROW'
  expect((await (await run()).json()).uncertainReviewerReminders).toBe(1)
  expect(assignment.reminderSentAt).toBeNull()
  providerOutcome = 'SENT'
  expect((await (await run()).json()).uncertainReviewerReminders).toBe(1)
  expect(providerCalls).toBe(2)
})
