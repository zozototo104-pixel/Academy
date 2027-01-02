import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { inviteDeliveryKey } from '../../src/lib/campus-graduation-invites'

const localDatabase = process.env.CAMPUS_GRAD_INVITE_LOCAL_DB
test.skipIf(!localDatabase)('concurrent admin requests commit only one invitation on isolated PostgreSQL', async () => {
  const parsed = new URL(localDatabase!)
  if (parsed.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' ||
      parsed.pathname !== '/campus_graduation_qa' || process.env.DATABASE_URL !== localDatabase ||
      process.env.DIRECT_URL !== localDatabase) throw new Error('Expected an explicitly isolated local fixture')
  const { db } = await import('@/lib/db')
  mock.module('@/lib/campus-access', () => ({ accessUser: async () => ({ role: 'ADMIN' }) }))
  mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
  const suffix = crypto.randomUUID(), email = suffix + '@example.test'
  const attempts: string[] = []
  mock.module('@/lib/mailer', () => ({ sendCampusGraduationInviteEmail: async ({ to }: { to: string }) => {
    attempts.push(to)
    return 'SENT'
  } }))
  const { GET, POST } = await import('../../src/app/api/campus/graduation-invites/route')
  const url = 'https://academy.test/api/campus/graduation-invites'
  const current = await db.user.create({data:{email,name:'خريج اصطناعي',password:'unused-fixture',emailVerifiedAt:new Date()}})
  const inactive = await db.user.create({data:{email:'inactive-'+email,name:'طالب غير مؤكد',password:'unused-fixture'}})
  const make = (tag:string,type:string,userId=current.id) => ({
    serial: tag+'-'+suffix, qrToken:tag+'-qr-'+suffix, holderName:'خريج اصطناعي', program:'برنامج تجريبي', type, legacy:true, userId,
  })
  try {
    const [a,b] = await Promise.all([
      db.certificate.create({data:make('a','PROGRAM_COMPLETION')}),
      db.certificate.create({data:make('b','PROGRAM_COMPLETION')}),
      db.certificate.create({data:make('accreditation','ACCREDITATION')}),
      db.certificate.create({data:make('unverified','PROGRAM_COMPLETION',inactive.id)}),
    ])
    const listing = await GET(new NextRequest(url))
    expect(listing.status).toBe(200)
    expect((await listing.json()).items.map((item: { certificateId: string }) => item.certificateId).sort()).toEqual([a.id,b.id].sort())
    const request = (body: object) => POST(new NextRequest(url,{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json','sec-fetch-site':'same-origin'}}))
    const responses = await Promise.all([request({certificateId:a.id}),request({certificateId:b.id}),request({all:true})])
    expect(responses.every((response) => [200,400].includes(response.status))).toBe(true)
    const summaries = await Promise.all(responses.map((response) => response.json()))
    expect(summaries.reduce((total, item) => total + (item.sent ?? 0),0)).toBe(1)
    expect(attempts).toEqual([email])
    expect((await request({all:true})).status).toBe(400)
    expect(await db.setting.count({where:{key:inviteDeliveryKey(email)}})).toBe(1)
  } finally {
    await db.setting.deleteMany({where:{key:inviteDeliveryKey(email)}})
    await db.certificate.deleteMany({where:{userId:{in:[current.id,inactive.id]}}})
    await db.user.deleteMany({where:{id:{in:[current.id,inactive.id]}}})
    await db.$disconnect()
  }
})
