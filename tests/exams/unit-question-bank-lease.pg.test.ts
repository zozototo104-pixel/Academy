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
mock.module('@/lib/db', () => ({ db: { questionBankGenerationJob: jobs, program: db.program, bookKnowledgeItem: db.bookKnowledgeItem, $transaction: db.$transaction.bind(db) } }))
const { ensureQuestionBankGenerationJob, questionBankJobCanRunStep, runNextQuestionBankGenerationJobStep } = await import('../../src/lib/question-bank-job')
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

pg('scheduled unit queue waits for grounded approvals even when the saved count reaches target', async () => {
  const ownProgram = programId + '-review'
  const unitId = 'unit-under-review'
  const phase = () => runNextQuestionBankGenerationJobStep(ownProgram, { resumable: true })
  try {
    await db.program.create({ data: { id: ownProgram, slug: ownProgram, titleAr: 'QA', description: 'Isolated question job', category: 'DIPLOMA' } })
    const job = await db.questionBankGenerationJob.create({ data: { programId: ownProgram, unitId, status: 'QUEUED', sourceScope: 'UNIT', requested: 4, saved: 4 } })
    await db.questionBankItem.createMany({ data: Array.from({ length: 4 }, (_, i) => ({
      id: ownProgram + '-' + i, programId: ownProgram, unitId, type: 'SHORT', text: 'Fixture ' + i,
      status: i < 3 ? 'APPROVED' : 'PENDING_REVIEW', qualityFlags: '["SOURCE_GROUNDED"]',
    })) })
    const get = () => db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: job.id } })
    expect(await phase()).toBeNull()
    expect(await get()).toMatchObject({ status: 'QUEUED', finishedAt: null, saved: 4 })
    const candidate = { id: ownProgram + '-3' }
    await db.questionBankItem.update({ where: candidate, data: { status: 'APPROVED', qualityFlags: '["NOT_SOURCE_GROUNDED"]' } })
    await phase()
    expect(await get()).toMatchObject({ status: 'QUEUED', finishedAt: null, saved: 4 })
    await db.questionBankItem.update({ where: candidate, data: { qualityFlags: '["SOURCE_GROUNDED"]' } })
    await phase()
    expect(await get()).toMatchObject({ status: 'COMPLETED', saved: 4 })
    expect((await get()).finishedAt).not.toBeNull()
    const traditional = await db.questionBankGenerationJob.create({ data: { programId: ownProgram, status: 'QUEUED', sourceScope: 'PROGRAM', requested: 4, saved: 4 } })
    await phase()
    expect((await db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: traditional.id } })).status).toBe('COMPLETED')
  } finally {
    await db.questionBankGenerationJob.deleteMany({ where: { programId: ownProgram } })
    await db.program.deleteMany({ where: { id: ownProgram } })
  }
})

pg('the scheduled queue dispatches a newer job beyond eight full units waiting for review', async () => {
  const ownProgram = programId + '-dispatch'
  const oldIds = Array.from({ length: 8 }, (_, i) => ownProgram + '-waiting-' + i)
  const runnableId = ownProgram + '-runnable'
  try {
    await db.program.create({ data: { id: ownProgram, slug: ownProgram, titleAr: 'QA', description: 'No fixture source content', category: 'DIPLOMA' } })
    await db.questionBankGenerationJob.createMany({ data: [
      ...oldIds.map((id, i) => ({
        id, programId: ownProgram, unitId: 'awaiting-' + i, sourceScope: 'UNIT',
        status: 'QUEUED', requested: 4, saved: 4, createdAt: new Date(Date.now() - 60_000),
      })),
      { id: runnableId, programId: ownProgram, sourceScope: 'PROGRAM', status: 'QUEUED', requested: 4, saved: 0 },
    ] })
    const result = await runNextQuestionBankGenerationJobStep(ownProgram, { resumable: true })
    // An actual worker ran and hit the expected safe source guard; no
    // provider could be called because this program has no V2 sources.
    expect(result?.id).toBe(runnableId)
    expect(result?.lastError).toContain('PROGRAM_V2_KNOWLEDGE_REQUIRED')
    expect(await db.questionBankGenerationJob.count({
      where: { id: { in: oldIds }, status: 'QUEUED', startedAt: null, finishedAt: null, saved: 4 },
    })).toBe(8)
  } finally {
    await db.setting.deleteMany({ where: { key: { in: ['QUESTION_BANK_JOB_FAILURES:' + runnableId, 'QUESTION_BANK_JOB_TRACE:' + runnableId] } } })
    await db.questionBankGenerationJob.deleteMany({ where: { programId: ownProgram } })
    await db.program.deleteMany({ where: { id: ownProgram } })
  }
})
