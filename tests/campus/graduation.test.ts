import {test,expect} from 'bun:test'
import {graduationInvitation} from '../../src/lib/campus-graduation'

test('replay link and Gaza appointment follow winter and summer dates at 18:00',()=>{
  const invite=(iso:string)=>graduationInvitation({id:'cert-1',issuedAt:new Date(iso)})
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
      enrollment:{certificateNo:'123',programId:'p'},serial:'123',admissionId:'a',admission:{userId:'student',programId:'p'}}
    mock.module('@/lib/db',()=>({db:{certificate:{findMany:async({where})=>{
      assert.equal(where.userId,user.id)
      assert.equal(where.enrollment.is.userId,user.id)
      assert.equal(where.enrollment.is.status,'COMPLETED')
      assert.equal(where.valid,true)
      assert.equal(where.legacy,false)
      assert.equal(where.revokedAt,null)
      assert.equal(where.type,'PROGRAM_COMPLETION')
      return user.id==='student'&&!revoked&&(!where.id||where.id===row.id)?[row]:[]
    }}}}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u.verified}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async()=>({ok:eligible})}))
    const {GET,POST}=await import('./src/app/api/campus/graduation/route.ts')
    const req=(query='?id=cert-1',site='same-origin')=>new NextRequest('https://test.invalid/api/campus/graduation'+query,{headers:{'sec-fetch-site':site}})
    assert.equal((await GET(req())).status,401)
    user={id:'other',verified:true,status:'ACTIVE'}
    assert.equal((await GET(req())).status,404)
    user.id='student'
    assert.equal((await GET(req('?id=other'))).status,404)
    assert.equal((await POST(req(''))).status,400)
    assert.equal((await POST(req('?id=cert-1','cross-site'))).status,400)
    assert.equal((await (await GET(req(''))).json()).events[0].name,undefined)
    const item=(await (await GET(req())).json()).events[0]
    assert.equal(item.name,'graduate')
    assert.equal(item.serial,undefined)
    assert.equal((await POST(req())).status,200)
    revoked=true
    assert.equal((await POST(req())).status,404)
    revoked=false;eligible=false
    assert.equal((await POST(req())).status,404)
    eligible=true;row.admission.userId='other'
    assert.equal((await POST(req())).status,404)
    row.admission.userId='student';row.enrollment.certificateNo='other'
    assert.equal((await POST(req())).status,404)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
