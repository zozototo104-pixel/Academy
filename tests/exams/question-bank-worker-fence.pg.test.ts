import { afterAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { withQuestionBankJobLease } from '../../src/lib/question-bank-job-lease'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw new Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const programId = 'question-bank-fence-' + crypto.randomUUID()

afterAll(async () => {
  if (url) {
    await db.questionBankGenerationJob.deleteMany({ where: { programId } })
    await db.setting.deleteMany({ where: { key: { startsWith: programId } } })
  }
  await db.$disconnect()
})

pg('late success and failure cannot write the result, trace, or counter of a newer question-bank worker', async () => {
  const oldLease = new Date(Date.now() - 10_000)
  const newLease = new Date(Date.now() + 60_000)
  const job = await db.questionBankGenerationJob.create({ data: { programId, status: 'RUNNING', lockedUntil: oldLease, saved: 2, requested: 4 } })
  const key = programId + '-trace'
  expect(await withQuestionBankJobLease(db, job.id, oldLease, async () => true)).toBeNull()
  await db.questionBankGenerationJob.update({ where: { id: job.id }, data: { lockedUntil: newLease } })
  await db.setting.create({ data: { key, value: 'new worker' } })
  const lateSuccess = await withQuestionBankJobLease(db, job.id, oldLease, async (tx) => {
    await tx.questionBankGenerationJob.update({ where: { id: job.id }, data: { lockedUntil: null, status: 'COMPLETED', saved: 4 } })
    return true
  })
  const lateFailure = await withQuestionBankJobLease(db, job.id, oldLease, async (tx) => {
    await tx.setting.update({ where: { key }, data: { value: 'stale failure' } })
    await tx.questionBankGenerationJob.update({ where: { id: job.id }, data: { status: 'FAILED', lockedUntil: null } })
    return true
  })
  expect(lateSuccess).toBeNull()
  expect(lateFailure).toBeNull()
  expect(await db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'RUNNING', saved: 2, lockedUntil: newLease })
  expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe('new worker')
  await expect(withQuestionBankJobLease(db, job.id, newLease, async (tx) => {
    await tx.setting.update({ where: { key }, data: { value: 'must roll back' } })
    throw new Error('fixture transaction failure')
  })).rejects.toThrow('fixture transaction failure')
  expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe('new worker')
  expect(await withQuestionBankJobLease(db, job.id, newLease, async (tx) => {
    await tx.setting.update({ where: { key }, data: { value: 'current worker committed' } })
    await tx.questionBankGenerationJob.update({ where: { id: job.id }, data: { status: 'COMPLETED', lockedUntil: null, saved: 4 } })
    return true
  })).toBe(true)
  expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe('current worker committed')
  expect(await db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'COMPLETED', saved: 4, lockedUntil: null })
})
