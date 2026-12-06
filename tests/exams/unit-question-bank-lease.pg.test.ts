import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw new Error('Dedicated local flexible_ci database required')
}

const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const programId = 'fixture-unit-question-lease-' + crypto.randomUUID()
let acquireAfterRead: Date | null = null
const jobs = new Proxy(db.questionBankGenerationJob, {
  get(target, key) {
    if (key === 'findFirst') {
      return async (args: Prisma.QuestionBankGenerationJobFindFirstArgs) => {
        const existing = await target.findFirst(args)
        if (existing && acquireAfterRead) {
          const acquiredUntil = acquireAfterRead
          acquireAfterRead = null
          await target.update({ where: { id: existing.id }, data: { lockedUntil: acquiredUntil } })
        }
        return existing
      }
    }
    const value = Reflect.get(target, key)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
mock.module('@/lib/db', () => ({ db: { questionBankGenerationJob: jobs } }))
const { ensureQuestionBankGenerationJob, questionBankJobCanRunStep } = await import('../../src/lib/question-bank-job')
const queue = (unitId: string) => ensureQuestionBankGenerationJob({ programId, unitId, requested: 12, manual: true })

afterAll(async () => {
  if (url) await db.questionBankGenerationJob.deleteMany({ where: { programId } })
  await db.$disconnect()
})

pg('resizing an active unit question job keeps the existing target and lease', async () => {
  const lockedUntil = new Date(Date.now() + 60_000)
  const job = await db.questionBankGenerationJob.create({ data: { programId, unitId: 'active', status: 'RUNNING', sourceScope: 'UNIT', requested: 4, lockedUntil } })
  const result = await queue('active')
  expect(result.id).toBe(job.id)
  const actual = await db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: job.id } })
  expect(actual.requested).toBe(4)
  expect(actual.lockedUntil?.getTime()).toBe(lockedUntil.getTime())
  expect(questionBankJobCanRunStep(actual)).toBe(false)
})

pg('resize does not clear a lease acquired after the lookup, but can resize an expired lease', async () => {
  const expired = new Date(Date.now() - 60_000)
  const lockedUntil = new Date(Date.now() + 60_000)
  const job = await db.questionBankGenerationJob.create({ data: { programId, unitId: 'race', status: 'RUNNING', sourceScope: 'UNIT', requested: 4, lockedUntil: expired } })
  acquireAfterRead = lockedUntil
  try {
    const preserved = await queue('race')
    expect(preserved.id).toBe(job.id)
    expect(preserved.requested).toBe(4)
    expect(preserved.lockedUntil?.getTime()).toBe(lockedUntil.getTime())
    expect(questionBankJobCanRunStep(preserved)).toBe(false)
  } finally {
    acquireAfterRead = null
  }

  await db.questionBankGenerationJob.update({ where: { id: job.id }, data: { lockedUntil: expired } })
  const resized = await queue('race')
  expect(resized.id).toBe(job.id)
  expect(resized.requested).toBe(12)
  expect(questionBankJobCanRunStep(resized)).toBe(true)
})
