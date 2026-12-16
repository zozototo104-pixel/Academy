import { expect, mock, test } from 'bun:test'

const editedQuestion = 'سؤال معدّل'
let question = editedQuestion
const changes: string[] = []
let read: () => Promise<number>
let existingAdmin: { id: string; role: string; password: string } | null = { id: 'existing', role: 'ADMIN', password: 'existing-hash' }
const accountsCreated: Array<{ password: string; role: string }> = []
const hashCalls: string[] = []
const write = (operation: string, result: unknown = {}) => async () => {
  changes.push(operation)
  return result
}
mock.module('@/lib/db', () => ({
  db: {
    program: { count: () => read(), upsert: write('program', { id: 'program' }), updateMany: async () => ({ count: 0 }) },
    unit: { findFirst: async () => null, create: write('unit', { id: 'unit' }) },
    exam: { findUnique: async () => null, create: write('exam', { id: 'exam' }) },
    question: {
      deleteMany: async () => { changes.push('delete'); question = ''; return { count: 1 } },
      create: async ({ data }: { data: { text: string } }) => { changes.push('question'); question = data.text },
    },
    user: {
      findUnique: async () => existingAdmin,
      create: async ({ data }: { data: { password: string; role: string } }) => { accountsCreated.push(data) },
      update: async () => { throw new Error('Bootstrap must not change an existing account') },
    },
  },
}))
mock.module('@/lib/auth', () => ({ hashPassword: (password: string) => { hashCalls.push(password); return 'fixture-hash' } }))
mock.module('@/lib/settings', () => ({ DEFAULT_SETTINGS: [] }))
mock.module('@/lib/program-tracks', () => ({ degreeSpecializationSeedPrograms: () => [], GENERIC_ALL_SPECIALIZATIONS_SLUGS: [] }))
mock.module('@/lib/academic-research', () => ({ ensureAcademicResearcherProgram: async () => null }))
mock.module('@/lib/academyData', () => ({ allSeedPrograms: [{
  slug: 'fixture', units: [{ order: 1, exam: { questions: [{ type: 'MCQ', text: 'سؤال افتراضي' }] } }],
}] }))
const { ensureCoreSeed } = await import('@/lib/bootstrap')

test('unavailable catalog is never treated as empty; a confirmed empty catalog still seeds', async () => {
  const interruption = Object.assign(new Error('fixture database unreachable'), { code: 'P1001' })
  read = async () => { throw interruption }
  await expect(ensureCoreSeed(true)).rejects.toBe(interruption)
  expect(changes).toEqual([])
  expect(question).toBe(editedQuestion)

  read = async () => 1
  await ensureCoreSeed(true)
  expect(changes).toEqual([])
  expect(question).toBe(editedQuestion)

  read = async () => 0
  await ensureCoreSeed(true)
  expect(changes).toEqual(['program', 'unit', 'exam', 'delete', 'question'])
  expect(question).toBe('سؤال افتراضي')
})

test('existing accounts are untouched; new admin needs explicit configuration', async () => {
  const env: Record<string, string | undefined> = process.env
  const previousMode = env.NODE_ENV
  const previousFlag = env.AACT_BOOTSTRAP_DEFAULT_ADMIN
  const previousPassword = env.AACT_BOOTSTRAP_ADMIN_PASSWORD
  const restore = (key: string, value: string | undefined) => { if (value === undefined) delete env[key]; else env[key] = value }
  const candidate = crypto.randomUUID()
  read = async () => 1
  try {
    env.NODE_ENV = 'production'
    env.AACT_BOOTSTRAP_DEFAULT_ADMIN = '1'
    env.AACT_BOOTSTRAP_ADMIN_PASSWORD = candidate
    const prior = { id: 'existing', role: 'STUDENT', password: 'unchanged-hash' }
    existingAdmin = prior
    await ensureCoreSeed(true)
    expect(existingAdmin).toEqual(prior)
    expect(hashCalls).toEqual([])
    expect(accountsCreated).toEqual([])

    existingAdmin = null
    delete env.AACT_BOOTSTRAP_ADMIN_PASSWORD
    await ensureCoreSeed(true)
    expect(accountsCreated).toEqual([])
    env.AACT_BOOTSTRAP_ADMIN_PASSWORD = 'short'
    await ensureCoreSeed(true)
    expect(accountsCreated).toEqual([])

    env.AACT_BOOTSTRAP_ADMIN_PASSWORD = candidate
    env.AACT_BOOTSTRAP_DEFAULT_ADMIN = '0'
    await ensureCoreSeed(true)
    expect(accountsCreated).toEqual([])

    env.AACT_BOOTSTRAP_DEFAULT_ADMIN = '1'
    await ensureCoreSeed(true)
    expect(hashCalls).toEqual([candidate])
    expect(accountsCreated).toMatchObject([{ password: 'fixture-hash', role: 'ADMIN' }])
  } finally {
    restore('NODE_ENV', previousMode)
    restore('AACT_BOOTSTRAP_DEFAULT_ADMIN', previousFlag)
    restore('AACT_BOOTSTRAP_ADMIN_PASSWORD', previousPassword)
  }
})
