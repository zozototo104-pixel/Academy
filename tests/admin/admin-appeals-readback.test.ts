/// <reference types="bun-types" />
// قراءة مفردة kind+id صارمة لمصالحة فقد الرد + إرجاع notified الفعلي
// (seq 3540/3556). مساعد الدرجات الحقيقي لا يُستبدل: حالات الفارغ
// والصفر الصريح تمرّ به كما في الإنتاج.
import { describe, test, expect, mock, beforeEach } from 'bun:test'

let program: any, unit: any, notifyResult = true, adminOk = true
let programUpdates = 0, unitUpdates = 0
const pick = (row: any, where: any, select: any) => {
  if (!row || where.id !== row.id) return null
  if (!select) return row
  const o: any = {}; for (const k of Object.keys(select)) o[k] = row[k]; return o
}
mock.module('@/lib/db', () => ({
  db: {
    programExamAttempt: {
      findUnique: async ({ where, select }: any) => pick(program, where, select),
      updateMany: async ({ where, data }: any) => {
        if (!program || program.id !== where.id || program.status !== 'GRADED' || program.appealStatus !== 'PENDING') return { count: 0 }
        Object.assign(program, data); programUpdates++; return { count: 1 }
      },
      findMany: async () => [],
    },
    examAttempt: {
      findUnique: async ({ where, select }: any) => pick(unit, where, select),
      updateMany: async ({ where, data }: any) => {
        if (!unit || unit.id !== where.id || unit.status !== 'GRADED' || unit.appealStatus !== 'PENDING') return { count: 0 }
        Object.assign(unit, data); unitUpdates++; return { count: 1 }
      },
      findMany: async () => [],
    },
  },
}))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => { if (!adminOk) throw new Error('UNAUTHORIZED'); return { id: 'adm1', name: 'أدمن' } },
}))
mock.module('@/lib/notify', () => ({ audit: async () => {}, notify: async () => notifyResult }))
mock.module('@/lib/enrollment-completion', () => ({ registerGraduationRequest: async () => null }))
mock.module('@/lib/semester-raise-hooks', () => ({ matureSemesterRaisesAfterGrading: async () => {} }))

const { GET, PATCH } = await import('../../src/app/api/admin/appeals/route')
const wrap = async (r: Response) => ({ status: r.status, body: await r.json(), cache: r.headers.get('cache-control') })
const getReq = (qs: string) => ({ nextUrl: new URL('http://x/api/admin/appeals' + qs) }) as any
const patchReq = (body: any) => ({ json: async () => body }) as any

beforeEach(() => {
  adminOk = true; notifyResult = true; programUpdates = 0; unitUpdates = 0
  program = { id: 'p1', userId: 's1', status: 'GRADED', appealStatus: 'PENDING', score: 50, finalScore: null, appealResponse: null, exam: { title: 'فصلي', passScore: 60, programId: 'pr1' } }
  unit = { id: 'u1', userId: 's2', status: 'GRADED', appealStatus: 'REVIEWED', score: 72, appealResponse: 'رد وحدة', exam: { title: 'وحدة', passScore: 60, unit: { programId: 'pr1' } } }
})

describe('admin appeals single read (strict kind)', () => {
  test('PROGRAM by kind+id returns bounded record with no-store', async () => {
    const r: any = await wrap(await GET(getReq('?attemptId=p1&kind=PROGRAM')))
    expect(r.status).toBe(200)
    expect(r.cache).toContain('no-store')
    expect(r.body.appeal).toEqual({ kind: 'PROGRAM', id: 'p1', appealStatus: 'PENDING', finalScore: null, appealResponse: null })
  })
  test('UNIT REVIEWED visible (list hides it), score as finalScore, no-store', async () => {
    const r: any = await wrap(await GET(getReq('?attemptId=u1&kind=UNIT')))
    expect(r.cache).toContain('no-store')
    expect(r.body.appeal).toEqual({ kind: 'UNIT', id: 'u1', appealStatus: 'REVIEWED', finalScore: 72, appealResponse: 'رد وحدة' })
  })
  test('missing or wrong kind is 400, empty id is 400', async () => {
    expect((await wrap(await GET(getReq('?attemptId=p1')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=p1&kind=program')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=p1&kind=X')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=&kind=PROGRAM')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=p1&attemptId=u1&kind=PROGRAM')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=p1&kind=PROGRAM&kind=UNIT')))).status).toBe(400)
    expect((await wrap(await GET(getReq('?attemptId=' + 'x'.repeat(201) + '&kind=PROGRAM')))).status).toBe(400)
  })
  test('kind mismatch never falls back to the other table', async () => {
    expect((await wrap(await GET(getReq('?attemptId=u1&kind=PROGRAM')))).status).toBe(404)
    expect((await wrap(await GET(getReq('?attemptId=p1&kind=UNIT')))).status).toBe(404)
  })
  test('same id in both tables: kind selects its own row only', async () => {
    program.id = 'same'; unit.id = 'same'
    const p: any = await wrap(await GET(getReq('?attemptId=same&kind=PROGRAM')))
    const u: any = await wrap(await GET(getReq('?attemptId=same&kind=UNIT')))
    expect(p.body.appeal).toEqual({ kind: 'PROGRAM', id: 'same', appealStatus: 'PENDING', finalScore: null, appealResponse: null })
    expect(u.body.appeal).toEqual({ kind: 'UNIT', id: 'same', appealStatus: 'REVIEWED', finalScore: 72, appealResponse: 'رد وحدة' })
  })
  test('attempt without appeal is not exposed', async () => {
    program.appealStatus = 'NONE'; unit.appealStatus = null
    const p: any = await wrap(await GET(getReq('?attemptId=p1&kind=PROGRAM')))
    const u: any = await wrap(await GET(getReq('?attemptId=u1&kind=UNIT')))
    expect(p.status).toBe(404); expect(p.body.appeal).toBeUndefined()
    expect(u.status).toBe(404); expect(u.body.appeal).toBeUndefined()
  })
  test('single GET requires admin', async () => {
    adminOk = false
    expect((await wrap(await GET(getReq('?attemptId=p1&kind=PROGRAM')))).status).toBe(401)
  })
})

describe('admin appeals PATCH kind + notified + grades', () => {
  test('kind=PROGRAM returns finalScore + notified, no-store, saves once, repeat 409', async () => {
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'PROGRAM', finalScore: 72, response: 'رد' })))
    expect(r.body).toEqual({ ok: true, finalScore: 72, notified: true })
    expect(r.cache).toContain('no-store')
    const again: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'PROGRAM', finalScore: 10, response: 'ثانٍ' })))
    expect(again.status).toBe(409)
    expect(programUpdates).toBe(1); expect(unitUpdates).toBe(0)
    expect(program.finalScore).toBe(72)
  })
  test('notified false is reported, decision still saved', async () => {
    notifyResult = false
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'PROGRAM', finalScore: 72, response: 'رد' })))
    expect(r.body.notified).toBe(false)
    expect(program.appealStatus).toBe('REVIEWED')
  })
  test('kind=UNIT path returns notified + finalScore', async () => {
    unit.appealStatus = 'PENDING'
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'u1', kind: 'UNIT', finalScore: 65, response: 'رد' })))
    expect(r.body).toEqual({ ok: true, finalScore: 65, notified: true })
    expect(unit.score).toBe(65); expect(programUpdates).toBe(0)
  })
  test('collision id: kind resolves only its table', async () => {
    program.id = 'same'; unit.id = 'same'; unit.appealStatus = 'PENDING'
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'same', kind: 'UNIT', finalScore: 65, response: 'رد' })))
    expect(r.status).toBe(200)
    expect(unitUpdates).toBe(1); expect(programUpdates).toBe(0)
    expect(program.appealStatus).toBe('PENDING')
  })
  test('legacy without kind still works for a single-table id', async () => {
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', finalScore: 72, response: 'رد' })))
    expect(r.status).toBe(200); expect(programUpdates).toBe(1)
  })
  test('legacy without kind rejects collision ambiguity without writing', async () => {
    program.id = 'same'; unit.id = 'same'; unit.appealStatus = 'PENDING'
    const r: any = await wrap(await PATCH(patchReq({ attemptId: 'same', finalScore: 72, response: 'رد' })))
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('APPEAL_KIND_AMBIGUOUS')
    expect(programUpdates).toBe(0); expect(unitUpdates).toBe(0)
    expect(program.appealStatus).toBe('PENDING'); expect(unit.appealStatus).toBe('PENDING')
  })
  test('wrong kind 400 and kind/id mismatch 404, nothing written', async () => {
    expect((await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'X', finalScore: 72, response: 'رد' })))).status).toBe(400)
    expect((await wrap(await PATCH(patchReq({ attemptId: 'u1', kind: 'PROGRAM', finalScore: 72, response: 'رد' })))).status).toBe(404)
    expect((await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'UNIT', finalScore: 72, response: 'رد' })))).status).toBe(404)
    expect((await wrap(await PATCH(patchReq({ attemptId: {}, kind: 'PROGRAM', finalScore: 72, response: 'رد' })))).status).toBe(400)
    expect(programUpdates).toBe(0); expect(unitUpdates).toBe(0)
  })
  test('empty finalScore rejected by the real helper, explicit zero accepted', async () => {
    const empty: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'PROGRAM', finalScore: '', response: 'رد' })))
    expect(empty.status).toBe(400); expect(programUpdates).toBe(0)
    expect(program.appealStatus).toBe('PENDING')
    const zero: any = await wrap(await PATCH(patchReq({ attemptId: 'p1', kind: 'PROGRAM', finalScore: 0, response: 'رد' })))
    expect(zero.status).toBe(200)
    expect(zero.body.finalScore).toBe(0)
    expect(program.finalScore).toBe(0)
  })
})
