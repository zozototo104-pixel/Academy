import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'plan-decision-' + crypto.randomUUID()
const programId = tag + '-program'
const admin = { id: tag + '-admin', role: 'ADMIN', name: 'QA admin' }
const assigned = { id: tag + '-assigned', role: 'SUPERVISOR', name: 'QA supervisor' }
const stranger = { id: tag + '-outside', role: 'SUPERVISOR', name: 'Unassigned QA supervisor' }
const staff = [admin, assigned, stranger]
let actor = admin
mock.module('@/lib/db', () => ({ db: raw }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const route = await import('../../src/app/api/learning-plans/route')
const { GET: sharedOverview } = await import('../../src/app/api/learning-shared-overview/route')
const endpoint = 'http://localhost/api/learning-plans?programId=' + programId
const patch = (revision: number, action: string, extra: object = {}) => route.PATCH(new NextRequest(endpoint,
  { method: 'PATCH', body: JSON.stringify({ programId, revision, action, ...extra }), headers: { 'content-type': 'application/json' } }))
const get = () => route.GET(new NextRequest(endpoint))

afterAll(async () => {
  if (url) {
    const userIds = staff.map(s => s.id)
    await raw.auditLog.deleteMany({ where: { entityId: programId } })
    await raw.notification.deleteMany({ where: { userId: { in: userIds } } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: { in: userIds } } })
  }
  await raw.$disconnect()
})

pg('admin decisions bind to a submitted version, preserve the plan and notify its owner once', async () => {
  await raw.user.createMany({ data: staff.map(s => ({ ...s, email: s.id + '@example.test', password: 'qa-only' })) })
  const program = await raw.program.create({ data: {
    id: programId, slug: programId, titleAr: 'خطة اختبار', description: 'Fixture', category: 'DIPLOMA', active: true,
  } })
  const setup = await raw.programLearningPlan.create({ data: {
    programId, supervisorId: assigned.id, status: 'SUBMITTED', outline: 'Actual plan outline', assessmentPlan: 'Current assessment engine',
  } })
  actor = assigned
  expect((await patch(1, 'return', { reason: 'للتعديل' })).status).toBe(403)
  expect((await patch(1, 'reject', { reason: 'غير كافٍ' })).status).toBe(403)
  actor = stranger
  expect((await patch(1, 'reject', { reason: 'غير كافٍ' })).status).toBe(404)
  actor = admin
  expect((await patch(1, 'reopen')).status).toBe(403)
  expect((await patch(1, 'return', { reason: '   ' })).status).toBe(400)
  expect((await patch(1, 'reject')).status).toBe(400)
  const concurrent = await Promise.all([patch(1, 'return', { reason: '  حدّد ساعات اللقاء  ' }), patch(1, 'return', { reason: '  حدّد ساعات اللقاء  ' })])
  expect(concurrent.map(r => r.status).sort()).toEqual([200, 409])
  const afterReturn = await raw.programLearningPlan.findUniqueOrThrow({ where: { programId } })
  expect(afterReturn).toMatchObject({ status: 'DRAFT', revision: 2, approvedAt: null, outline: setup.outline, assessmentPlan: setup.assessmentPlan })
  expect((await patch(1, 'approve')).status).toBe(409)

  const returned = await raw.auditLog.findFirstOrThrow({ where: { entityId: programId, action: 'LEARNING_PLAN_RETURNED' } })
  expect(returned.actorId).toBe(admin.id)
  expect(JSON.parse(returned.details!)).toEqual({
    action: 'return', reason: 'حدّد ساعات اللقاء', previousRevision: 1, nextRevision: 2, previousStatus: 'SUBMITTED', nextStatus: 'DRAFT',
  })
  expect(await raw.notification.count({ where: { userId: assigned.id, title: 'أعيد إصدار الخطة للتعديل' } })).toBe(1)
  actor = stranger
  expect((await (await get()).json()).plans).toEqual([])
  expect(await raw.notification.count({ where: { userId: stranger.id } })).toBe(0)
  actor = assigned
  expect((await (await get()).json()).plans[0].lastAdministrativeDecision).toMatchObject({ action: 'return', reason: 'حدّد ساعات اللقاء', previousRevision: 1 })
  expect((await patch(2, 'submit')).status).toBe(200)
  actor = admin
  expect((await patch(3, 'reject', { reason: 'المقترح الحالي لا يوضح الخطة العملية' })).status).toBe(200)
  expect(await raw.auditLog.count({ where: { entityId: programId, action: 'LEARNING_PLAN_REJECTED' } })).toBe(1)
  expect((await (await get()).json()).plans[0].lastAdministrativeDecision).toMatchObject({ action: 'reject', previousRevision: 3 })
  expect(await raw.notification.count({ where: { userId: assigned.id, title: 'رُفض الإصدار المقدّم من الخطة' } })).toBe(1)
  actor = assigned
  expect((await patch(4, 'submit')).status).toBe(200)
  actor = admin
  expect((await patch(5, 'approve')).status).toBe(200)
  const decisionView = () => sharedOverview(new NextRequest('http://localhost/api/learning-shared-overview?programId=' + programId + '&kind=decisions'))
  const readEvents = async () => {
    const reply = await decisionView()
    expect(reply.status).toBe(200)
    const {audit:{events}} = await reply.json()
    return events
  }
  const events = await readEvents()
  expect(events).toHaveLength(3)
  const event = (action:string) => events.find((row:{action:string}) => row.action === action)
  expect(event('LEARNING_PLAN_RETURNED')).toMatchObject({
    actorName:admin.name,operation:'إعادة للتعديل',reason:'حدّد ساعات اللقاء',
    previous:['الإصدار: 1','SUBMITTED'],next:['الإصدار: 2','DRAFT'],
  })
  expect(event('LEARNING_PLAN_REJECTED')).toMatchObject({
    actorName:admin.name,operation:'رفض الإصدار',reason:'المقترح الحالي لا يوضح الخطة العملية',
    previous:['الإصدار: 3','SUBMITTED'],next:['الإصدار: 4','DRAFT'],
  })
  expect(event('LEARNING_PLAN_APPROVED')).toMatchObject({
    actorName:admin.name,operation:'اعتماد',reason:null,
    previous:['الإصدار: 5','SUBMITTED'],next:['الإصدار: 6','APPROVED'],
  })
  actor = assigned
  expect(await readEvents()).toEqual(events)
  actor = stranger
  expect((await decisionView()).status).toBe(404)
  actor = admin

  expect((await patch(6, 'reopen')).status).toBe(200)
  expect(await raw.program.findUniqueOrThrow({ where: { id: programId } })).toEqual(program)
})
