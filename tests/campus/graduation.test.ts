import {test,expect} from 'bun:test'
import {graduationInvitation} from '../../src/lib/campus-graduation'

test('invitation link and Gaza appointment follow winter and summer dates at 18:00',()=>{
  const invite=(iso:string)=>graduationInvitation({id:'cert-1',issuedAt:new Date(iso)})
  const notice=invite('2026-01-12T15:59Z')
  expect(notice.appointment).toContain('الموعد المقترح')
  expect(notice.message).toContain('يمكنك الدخول قبله')
  expect(notice.message).toContain('مرة واحدة لكل شهادة')
  expect(invite('2026-01-12T15:59Z').appointment).not.toBe(invite('2026-01-12T16:00Z').appointment)
  expect(invite('2026-07-12T14:59Z').appointment).not.toBe(invite('2026-07-12T15:00Z').appointment)
  expect(invite('2026-07-12T15:00Z')).toEqual(invite('2026-07-13T08:00Z'))
  expect(invite('2026-07-12T15:00Z').href).toBe('/campus/graduation/cert-1')
})
test('private graduation rechecks owner, valid record and eligibility on receipt, without issuing',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import {NextRequest} from 'next/server'
    import assert from 'node:assert/strict'
    let user=null, eligible=true,revoked=false
    const row={id:'cert-1',holderName:'graduate',issuedAt:new Date(),program:'Course',
      userId:'student',enrollmentId:'e',enrollment:{userId:'student',status:'COMPLETED',certificateNo:'123',programId:'p'},serial:'123',admissionId:'a',admission:{userId:'student',programId:'p'}}
    const campusGraduation={
      createMany:async({data})=>{row.ceremony??={...data[0],completedAt:null}},
      updateMany:async({where,data})=>{
        const c=row.ceremony
        if(!c||c.completedAt||where.certificateId!==row.id||where.userId!==c.userId)return {count:0}
        if(where.OR?!(c.ticket===where.OR[0].ticket||c.expiresAt<=where.OR[1].expiresAt.lte):
          c.ticket!==where.ticket||c.expiresAt<=where.expiresAt.gt)return {count:0}
        Object.assign(c,data)
        return {count:1}
      }
    }
    mock.module('@/lib/db',()=>({db:{campusGraduation,certificate:{findMany:async({where})=>{
      assert.equal(where.OR[0].userId,user.id)
      assert.equal(where.OR[1].enrollment.is.userId,user.id)
      assert.equal(where.OR[1].enrollment.is.status,'COMPLETED')
      assert.equal(where.valid,true)
      assert.equal(where.legacy,undefined)
      assert.equal(where.revokedAt,null)
      assert.equal(where.type,'PROGRAM_COMPLETION')
      return user.id==='student'&&!revoked&&(!where.id||where.id===row.id)?[row]:[]
    }}}}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u.verified}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async()=>({ok:eligible})}))
    const {GET,POST}=await import('./src/app/api/campus/graduation/route.ts')
    const ticket='a'.repeat(36),other='b'.repeat(36)
    const req=(query='?id=cert-1&action=receive',site='same-origin',key=ticket)=>new NextRequest('https://test.invalid/api/campus/graduation'+query,{headers:{'sec-fetch-site':site,'x-campus-ticket':key}})
    assert.equal((await GET(req())).status,401)
    for (const [verified,status] of [[false,'ACTIVE'],[true,'DISABLED']]) {
      user={id:'student',verified,status}
      assert.equal((await GET(req())).status,403)
      assert.equal((await POST(req('?id=cert-1&action=enter'))).status,403)
      assert.equal(row.ceremony,undefined)
    }
    user={id:'other',verified:true,status:'ACTIVE'}
    assert.equal((await GET(req())).status,404)
    user.id='student'
    assert.equal((await GET(req('?id=other'))).status,404)
    assert.equal((await POST(req(''))).status,400)
    assert.equal((await POST(req('?id=cert-1&action=enter','cross-site'))).status,400)
    assert.equal((await (await GET(req(''))).json()).events[0].name,undefined)
    const item=(await (await GET(req())).json()).events[0]
    assert.equal(item.certificateId,'cert-1')
    assert.equal(row.ceremony,undefined)
    assert.equal(item.name,'graduate')
    assert.equal(item.programId,'p')
    assert.equal(item.serial,undefined)
    row.enrollment.status='CERTIFIED'
    assert.equal((await GET(req())).status,200)
    row.enrollment.certificateNo='other'
    assert.equal((await GET(req())).status,404)
    row.enrollment.certificateNo='123'
    row.enrollment.status='ACTIVE'
    assert.equal((await GET(req())).status,404)
    row.enrollment.status='COMPLETED'
    const enter=(key=ticket)=>POST(req('?id=cert-1&action=enter','same-origin',key))
    assert.equal((await POST(req())).status,409)
    const started=await enter()
    assert.equal(started.status,200)
    assert.equal((await started.json()).events[0].started,true)
    assert.equal((await enter(other)).status,409)
    assert.equal((await POST(req('?id=cert-1&action=leave'))).status,200)
    assert.equal((await enter(other)).status,200)
    assert.equal((await POST(req())).status,409)
    row.ceremony.expiresAt=new Date(0)
    assert.equal((await enter()).status,200)
    const race=await Promise.all([POST(req()),POST(req())])
    assert.equal(race.filter(r=>r.status===200).length,1)
    assert.equal((await race.find(r=>r.status===200).json()).events[0].completed,true)
    assert.equal((await enter()).status,410)
    const beforePhoto=JSON.stringify(row.ceremony)
    const restored=await GET(req('?id=cert-1&photo=1'))
    assert.equal(restored.status,200)
    assert.equal((await restored.json()).events[0].completed,true)
    assert.equal(JSON.stringify(row.ceremony),beforePhoto)
    assert.equal((await POST(req('?id=cert-1&action=receive&photo=1'))).status,410)
    assert.equal((await GET(req())).status,410)
    assert.equal((await POST(req())).status,410)
    assert.equal((await (await GET(req(''))).json()).events[0].completed,true)
    assert.equal((await (await GET(req(''))).json()).events[0].certificateId,'cert-1')
    assert.equal(JSON.stringify(row.ceremony),beforePhoto)
    row.ceremony=null
    revoked=true
    assert.equal((await POST(req())).status,404)
    revoked=false;eligible=false
    assert.equal((await POST(req())).status,404)
    eligible=true;row.admission.userId='other'
    assert.equal((await POST(req())).status,404)
    row.admission.userId='student';row.enrollment.certificateNo='other'
    assert.equal((await POST(req())).status,404)
    row.legacy=true
    assert.equal((await GET(req())).status,404)
    row.enrollment=null;row.enrollmentId=null
    assert.equal((await enter()).status,200)
    assert.equal((await POST(req())).status,200)
    assert.equal((await (await GET(req(''))).json()).events[0].href,'/campus/graduation/cert-1')
    row.userId='other'
    assert.equal((await GET(req())).status,404)
    row.userId=null;row.admissionId=null;row.admission=null
    assert.equal((await GET(req())).status,404)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
