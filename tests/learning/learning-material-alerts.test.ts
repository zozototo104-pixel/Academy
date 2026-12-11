import type { Prisma } from '@prisma/client'
import { describe, expect, test } from 'bun:test'
import { recordOverdueMaterialAlerts } from '@/lib/learning-material-alerts'

const now = new Date('2026-12-05T10:00:00Z')
const dueAt = new Date('2026-12-04T10:00:00Z')

function fixture(status = 'EXPECTED', deadline = dueAt, active = true, approved = true, bookId: string | null = status === 'EXPECTED' ? null : 'linked-book') {
  let missing = false
  let revoked = false
  let intake: { cohortId: string; lecturerId: string; assignmentRevision: number; assignment: { revision: number } } | null = null
  const keys = new Set<string>()
  const notices: Array<{ userId: string }> = []
  const users = [
    { id:'admin', role:'ADMIN', email:'admin@example.test', status:'ACTIVE' },
    { id:'owner', role:'SUPERVISOR', email:'owner@example.test', status:'ACTIVE' },
    { id:'lecturer', role:'SUPERVISOR', email:'lecturer@example.test', status:'ACTIVE' },
    { id:'other', role:'SUPERVISOR', email:'other@example.test', status:'ACTIVE' },
    { id:'inactive', role:'ADMIN', email:'inactive@example.test', status:'SUSPENDED' },
    { id:'placeholder', role:'ADMIN', email:'placeholder@aact.test', status:'ACTIVE' },
  ]
  const tx = {
    $queryRaw: async (sql:TemplateStringsArray) => sql[0].includes('LearningCohortLecturerAssignment')
      ? (revoked ? [] : [{ active:true }]) : missing ? [] : [{ id:'material' }],
    learningMaterialMilestone: { findFirst: async ({ where }: any) => (
      (where.OR ? where.OR.some((rule: any) => typeof rule.status === 'string' ? rule.status === status : rule.status?.in.includes(status) && rule.bookId === bookId) : status === where.status) && deadline <= where.dueAt.lte &&
      approved === (where.plan.status === 'APPROVED') && active === where.plan.program.active
      ? { id:'material', title:'كتاب تدريبي', programId:'program', semester:1, dueAt:deadline, status, plan:{ supervisorId:'owner', program:{ titleAr:'برنامج اختبار' } } }
      : null
    ) },
    learningMaterialIntake: { findFirst: async () => intake },
    user: { findMany: async ({ where }: any) => users.filter(u => u.status === where.status &&
      where.OR.some((rule: any) => rule.role === u.role && (rule.id === undefined || rule.id === u.id))) },
    notificationOutbox: { createMany: async ({ data, skipDuplicates }: any) => {
      expect(skipDuplicates).toBe(true)
      expect(data[0]).toMatchObject({ status:'SENT', emailStatus:'SKIPPED', sentAt:now })
      if (keys.has(data[0].idempotencyKey)) return { count:0 }
      keys.add(data[0].idempotencyKey)
      return { count:1 }
    } },
    notification: { create: async ({ data }: any) => { notices.push(data) } },
  } as unknown as Prisma.TransactionClient
  return { tx, notices, keys, setMissing: () => { missing = true }, revoke: () => { revoked = true }, assign: (revision:number) => { intake = { cohortId:'cohort', lecturerId:'lecturer', assignmentRevision:revision, assignment:{ revision:2 } } } }
}

describe('overdue teaching material alerts', () => {
  test('notifies only active scoped staff, and replay does not duplicate', async () => {
    const f = fixture()
    expect(await recordOverdueMaterialAlerts(f.tx, 'material', now)).toBe(2)
    expect(await recordOverdueMaterialAlerts(f.tx, 'material', now)).toBe(0)
    expect(f.notices.map(n => n.userId)).toEqual(['admin','owner'])
    expect([...f.keys]).toEqual(['admin','owner'].map(id => `learning-material-overdue:material:${dueAt.toISOString()}:${id}`))
  })

  test('the currently assigned lecturer receives the existing overdue task once; stale or received tasks do not', async () => {
    const live=fixture()
    live.assign(2)
    expect(await recordOverdueMaterialAlerts(live.tx, 'material', now)).toBe(3)
    expect(await recordOverdueMaterialAlerts(live.tx, 'material', now)).toBe(0)
    expect(live.notices.filter(n=>n.userId==='lecturer')).toHaveLength(1)
    const stale=fixture()
    stale.assign(1)
    expect(await recordOverdueMaterialAlerts(stale.tx, 'material', now)).toBe(2)
    expect(stale.notices.filter(n=>n.userId==='lecturer')).toHaveLength(0)
    const revoked=fixture()
    revoked.assign(2)
    revoked.revoke()
    expect(await recordOverdueMaterialAlerts(revoked.tx, 'material', now)).toBe(2)
    expect(revoked.notices.filter(n=>n.userId==='lecturer')).toHaveLength(0)
    const received=fixture('RECEIVED')
    received.assign(2)
    expect(await recordOverdueMaterialAlerts(received.tx, 'material', now)).toBe(0)
  })

  test('an overdue received or confirmed material with a removed source alerts once, without a new deadline', async () => {
    for (const state of ['RECEIVED', 'CONFIRMED']) {
      const f = fixture(state, dueAt, true, true, null)
      expect(await recordOverdueMaterialAlerts(f.tx, 'material', now)).toBe(2)
      expect(await recordOverdueMaterialAlerts(f.tx, 'material', now)).toBe(0)
      expect([...f.keys]).toEqual(['admin','owner'].map(id => `learning-material-overdue:material:${dueAt.toISOString()}:${id}:missing-source`))
      expect(f.notices.map(row => row.userId)).toEqual(['admin','owner'])
    }
  })

  test('does not notify for received material with a source, future, inactive, unapproved or deleted material', async () => {
    const deleted = fixture()
    deleted.setMissing()
    for (const f of [
      fixture('RECEIVED'), fixture('CONFIRMED'), fixture('CONFIRMED', new Date('2026-12-06T00:00:00Z'), true, true, null),
      fixture('EXPECTED', new Date('2026-12-06T00:00:00Z')),
      fixture('EXPECTED', dueAt, false), fixture('EXPECTED', dueAt, true, false), deleted,
    ]) {
      expect(await recordOverdueMaterialAlerts(f.tx, 'material', now)).toBe(0)
      expect(f.notices).toEqual([])
    }
  })
})

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
const pgTest = databaseUrl ? test : test.skip

pgTest('PostgreSQL rolls back an incomplete alert and deduplicates concurrent deliveries', async () => {
  const url = new URL(databaseUrl!)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
  const { PrismaClient } = await import('@prisma/client')
  const db = new PrismaClient({ datasources: { db: { url: url.href } } })
  const tag = 'material-alert-' + crypto.randomUUID()
  const admin = tag + '-admin', supervisor = tag + '-supervisor', other = tag + '-other'
  const users = [admin, supervisor, other]
  const events = { idempotencyKey: { startsWith: `learning-material-overdue:${tag}:` } }
  const visible = { userId: { in: users }, type: 'LEARNING_MATERIAL_OVERDUE' }
  try {
    await db.user.createMany({ data: users.map((id,i) => ({
      id, email: id+'@example.test', name:'QA', role: i === 0 ? 'ADMIN' : 'SUPERVISOR', password:'test-only',
    })) })
    await db.program.create({ data: { id:tag, slug:tag, titleAr:'برنامج اختبار', description:'QA', category:'DIPLOMA', active:true } })
    await db.programLearningPlan.create({ data: {
      programId:tag, supervisorId:supervisor, status:'APPROVED', approvedAt:now,
    } })
    await db.learningMaterialMilestone.create({ data: {
      id:tag, programId:tag, title:tag, semester:1, dueAt,
    } })
    await expect(db.$transaction(async tx => {
      await recordOverdueMaterialAlerts(tx, tag, now)
      throw Error('fixture transaction abort')
    })).rejects.toThrow('fixture transaction abort')
    expect(await db.notificationOutbox.count({ where: events })).toBe(0)
    expect(await db.notification.count({ where: visible })).toBe(0)
    const outcomes = await Promise.all([1,2].map(() => db.$transaction(tx => recordOverdueMaterialAlerts(tx, tag, now))))
    expect(outcomes.filter(n => n === 0)).toHaveLength(1)
    const notices = await db.notification.findMany({ where: visible, select: { userId:true } })
    expect(notices.map(n => n.userId).sort()).toEqual([admin,supervisor].sort())
    const saved = await db.notificationOutbox.findMany({ where: events, select: { status:true, emailStatus:true } })
    expect(saved.length).toBeGreaterThanOrEqual(2)
    expect(saved.every(row => row.status==='SENT' && row.emailStatus==='SKIPPED')).toBe(true)
    const source = await db.book.create({ data: { programId:tag, title:'Synthetic material source', semester:1, link:'https://example.test/source' } })
    await db.learningMaterialMilestone.update({ where:{id:tag}, data:{status:'CONFIRMED', bookId:source.id} })
    expect(await db.$transaction(tx => recordOverdueMaterialAlerts(tx, tag, now))).toBe(0)
    await db.book.delete({ where:{id:source.id} })
    expect(await db.learningMaterialMilestone.findUnique({ where:{id:tag}, select:{ status:true, bookId:true } })).toEqual({ status:'CONFIRMED', bookId:null })
    const replay = await Promise.all([1,2].map(() => db.$transaction(tx => recordOverdueMaterialAlerts(tx, tag, now))))
    expect(replay.filter(n => n > 0)).toHaveLength(1)
    expect(await db.notification.count({ where:{...visible,title:'مصدر مادة متأخرة غير متاح'} })).toBe(2)

    const cohort=await db.learningCohort.create({data:{programId:tag,title:'QA intake cohort',planRevision:1,startPolicy:'MANUAL'}})
    const assignment=await db.learningCohortLecturerAssignment.create({data:{cohortId:cohort.id,lecturerId:other,revision:2}})
    const book=await db.book.create({data:{programId:tag,title:'Assigned source',semester:1,link:'https://example.test/assigned'}})
    const cases=[tag+'-assigned',tag+'-stale',tag+'-revoked']
    await db.learningMaterialMilestone.createMany({data:cases.map(id=>({id,programId:tag,title:id,semester:1,dueAt}))})
    await db.learningMaterialIntake.createMany({data:cases.map((materialId,i)=>({
      materialId,cohortId:cohort.id,lecturerId:other,sourceBookId:book.id,
      assignmentRevision:i===1?assignment.revision-1:assignment.revision,active:i!==2,
    }))})
    const run=(id:string)=>db.$transaction(tx=>recordOverdueMaterialAlerts(tx,id,now))
    for(const id of cases)await run(id)
    expect(await run(cases[0])).toBe(0)
    const tasks=await db.notification.findMany({where:{userId:other,type:'LEARNING_ASSIGNED_MATERIAL_OVERDUE'}})
    expect(tasks).toHaveLength(1)
    expect(tasks[0].body).toContain(cases[0])
    expect(tasks[0].body).not.toContain(cases[1])


  } finally {
    await db.notification.deleteMany({ where: { type:'LEARNING_MATERIAL_OVERDUE', body: { contains:tag } } })
    await db.notification.deleteMany({ where: visible })
    await db.notification.deleteMany({ where:{type:'LEARNING_ASSIGNED_MATERIAL_OVERDUE',userId:{in:users}} })
    await db.notificationOutbox.deleteMany({ where:{idempotencyKey:{startsWith:`learning-material-overdue:${tag}`}} })
    await db.learningMaterialIntake.deleteMany({ where:{material:{programId:tag}} })
    await db.learningCohortLecturerAssignment.deleteMany({ where:{cohort:{programId:tag}} })
    await db.program.deleteMany({ where: { id:tag } })
    await db.user.deleteMany({ where: { id: { in:users } } })
    await db.$disconnect()
  }
})
