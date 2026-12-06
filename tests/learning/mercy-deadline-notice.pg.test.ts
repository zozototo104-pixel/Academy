import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// No dispatcher, mail transport, or external delivery. Enqueue is the boundary
// under test. A real disposable Postgres transaction proves state rollback.
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci database required')
}
const pgTest = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'mercy-deadline-' + crypto.randomUUID()
const userId = tag + '-student'
let actor = userId
let refuseNotice = false
const routeDb = db.$extends({ query: { notificationOutbox: {
  async createMany({ args, query }) {
    if (refuseNotice) throw Error('isolated notice failure')
    return query(args)
  },
} } })
mock.module('@/lib/db', () => ({ db: routeDb }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: actor, role: 'STUDENT' }) }))
const { lapseOverdueMercy } = await import('../../src/lib/mercy')
const submit = await import('../../src/app/api/mercy/submit/route')
const post = (id: string) => submit.POST(new NextRequest('http://localhost/api/mercy/submit', {
  method: 'POST', body: JSON.stringify({ mercyId:id, text:'تسليم اختباري' }),
}))

afterAll(async () => {
  if (url) {
    await db.notificationOutbox.deleteMany({ where:{ recipientUserId:userId } })
    await db.mercyRequest.deleteMany({ where:{ userId } })
  }
  await db.$disconnect()
})

pgTest('late owner request and scheduled scan share one durable notice; failed enqueue leaves an eligible retry', async () => {
  const make = (label: string, future=false) => db.mercyRequest.create({ data: {
    id: tag+'-'+label, enrollmentId:tag+'-e-'+label, userId, programId:tag+'-p', semester:1,
    status:'ACTIVITY_ASSIGNED', dueAt:new Date(Date.now()+(future?1:-1)*86400000), previousAverage:47,
  } })
  const fetch = (id:string) => db.mercyRequest.findUniqueOrThrow({ where:{id} })
  const notices = (id:string) => db.notificationOutbox.findMany({ where:{idempotencyKey:'mercy-lapsed:'+id} })
  const assertLapsed = async (id:string) => {
    expect(await fetch(id)).toMatchObject({status:'LAPSED',previousAverage:47,score:null,newAverage:null,submittedAt:null})
    const rows = await notices(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({kind:'MERCY_LAPSED',recipientUserId:userId,recipientRole:null,status:'PENDING',emailStatus:'PENDING'})
  }

  const direct=await make('direct')
  actor=tag+'-other'
  expect((await post(direct.id)).status).toBe(403)
  expect(await notices(direct.id)).toHaveLength(0)
  expect((await fetch(direct.id)).status).toBe('ACTIVITY_ASSIGNED')
  actor=userId
  const late=await post(direct.id)
  expect(late.status).toBe(409)
  expect(await late.json()).toMatchObject({code:'MERCY_DEADLINE_PASSED'})
  await assertLapsed(direct.id)
  await lapseOverdueMercy(db)
  await assertLapsed(direct.id)

  const retry=await make('retry')
  refuseNotice=true
  try {
    expect(await (await post(retry.id)).json()).toMatchObject({code:'MERCY_DEADLINE_PASSED'})
  } finally { refuseNotice=false }
  expect((await fetch(retry.id)).status).toBe('ACTIVITY_ASSIGNED')
  expect(await notices(retry.id)).toHaveLength(0)
  await lapseOverdueMercy(db)
  expect(await (await post(retry.id)).json()).toMatchObject({code:'MERCY_WRONG_STATE'})
  await assertLapsed(retry.id)

  const race=await make('race')
  const [raced]=await Promise.all([post(race.id),lapseOverdueMercy(db)])
  expect(raced.status).toBe(409)
  expect(['MERCY_DEADLINE_PASSED','MERCY_WRONG_STATE']).toContain((await raced.json()).code)
  await assertLapsed(race.id)
  const future=await make('on-time',true)
  expect((await post(future.id)).status).toBe(200)
  expect((await fetch(future.id)).status).toBe('SUBMITTED')
  expect(await notices(future.id)).toHaveLength(0)
})
