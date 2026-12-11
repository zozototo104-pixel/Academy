import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const approved = 'test-project:br-approved:academy_flexible_qa'
const versionId = 'b14a6a94-28ce-4b88-9205-179e24dcf7aa'
const verified = { database: 'academy_flexible_qa', projectId: 'test-project', branchId: 'br-approved' }
let current = verified
let admin = true
let transactions = 0
let writes = 0
let replayed = false
const tx = { $queryRaw: async () => [current],
  learningCohort: { findUnique: async () => ({ id: 'fixture-cohort', planRevision: 2, status: 'COLLECTING', activatedAt: null,
    plan: { revision: 2, status: 'APPROVED', teachingMode: 'HUMAN_LED' } }) },
  cohortCurriculumVersion: { findMany: async () => [{ id: 'old-edition', revision: 1, planRevision: 1 },
    { id: versionId, revision: 2, planRevision: 2 }] },
}
mock.module('@/lib/auth', () => ({ requireAdmin: async () => {
  if (!admin) throw new Error('UNAUTHORIZED')
  return { id: 'fixture-admin' }
} }))
mock.module('@/lib/db', () => ({ db: { $transaction: async (fn: (db: typeof tx) => unknown) => {
  transactions++
  return fn(tx)
} } }))
mock.module('@/lib/cohort-curriculum-publication', () => ({
  CurriculumPublicationError: class extends Error {
    constructor(message: string, readonly status = 409) { super(message) }
  },
  publishPreparedCohortCurriculum: async (_tx: unknown, id: string, input: Record<string, unknown>) => {
    expect(id).toBe('fixture-admin')
    expect(input).toEqual({ cohortId: 'fixture-cohort', versionId, planRevision: 1, versionRevision: 2 })
    if (!replayed) writes++
    return { id: versionId, activatedAt: new Date('2026-12-10T00:00:00Z'), replayed }
  },
}))

const { GET, POST } = await import('../../src/app/api/admin/cohort-curriculum/publish/route')
const request = (planRevision = 1) => new NextRequest('http://localhost/api/admin/cohort-curriculum/publish', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    cohortId: 'fixture-cohort', versionId, planRevision, versionRevision: 2,
  }),
})

test('publication is opt-in and reaches its writer only for the approved preview database and admin', async () => {
  const keys = ['VERCEL_ENV', 'AACT_COHORT_CURRICULUM_PUBLICATION_QA', 'AACT_QA_DB_IDENTITY'] as const
  const previous = keys.map(key => process.env[key])
  try {
    process.env.VERCEL_ENV = 'preview'
    process.env.AACT_QA_DB_IDENTITY = approved
    delete process.env.AACT_COHORT_CURRICULUM_PUBLICATION_QA
    expect((await POST(request())).status).toBe(404)
    process.env.AACT_COHORT_CURRICULUM_PUBLICATION_QA = 'true'
    process.env.VERCEL_ENV = 'production'
    expect((await POST(request())).status).toBe(404)
    process.env.VERCEL_ENV = 'preview'
    admin = false
    expect((await POST(request())).status).toBe(403)
    admin = true
    expect((await POST(request(0))).status).toBe(400)
    expect(transactions).toBe(0)
    current = { ...verified, branchId: 'br-other' }
    const denied = await POST(request())
    expect(denied.status).toBe(409)
    expect(JSON.stringify(await denied.json())).not.toContain(approved)
    expect(writes).toBe(0)
    current = verified
    const stored = await POST(request())
    expect(stored.status).toBe(201)
    expect(stored.headers.get('cache-control')).toContain('no-store')
    replayed = true
    expect((await POST(request())).status).toBe(200)
    expect(writes).toBe(1)
    const check = await GET(new NextRequest('http://localhost/api/admin/cohort-curriculum/publish?cohortId=fixture-cohort'))
    expect(await check.json()).toEqual({ enabled: true, requiresEdition: true, canPublish: false,
      versions: [{ id: versionId, revision: 2, planRevision: 2 }] })
    expect(writes).toBe(1)
  } finally {
    keys.forEach((key, i) => {
      const value = previous[i]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    })
  }
})
