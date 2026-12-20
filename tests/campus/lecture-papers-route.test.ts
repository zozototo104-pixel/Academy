import { expect, test } from 'bun:test'

test('lecture paper listing uses the current human program and existing book visibility',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor=null
    let allowed=['program-a']
    let fail=false
    const calls=[]
    mock.module('next/server',()=>({NextResponse:Response}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/email-verification',()=>({shouldRequireEmailVerification:u=>!u.emailVerifiedAt}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/learning-material-policy',()=>({visibleStudyBooks:id=>({verifiedBookScope:id})}))
    mock.module('@/lib/lectures/access',()=>({getActiveLectureProgramIds:async(...args)=>{
      assert.deepEqual(args,['student-a',false,true]);return allowed
    }}))
    mock.module('@/lib/db',()=>({db:{book:{findMany:async q=>{
      calls.push(q);if(fail)throw Error('db');return [{id:'pdf-a',title:'الملف الأصلي'}]
    }}}}))
    const {GET}=await import('./src/app/api/campus/lectures/papers/route')
    const get=(query)=>GET({nextUrl:new URL('https://example.invalid/?'+query)})
    assert.equal((await get('programId=program-a')).status,401)
    actor={id:'student-a',role:'SUPERVISOR',emailVerifiedAt:new Date()}
    assert.equal((await get('programId=program-a')).status,403)
    actor={...actor,role:'STUDENT',emailVerifiedAt:null}
    assert.equal((await get('programId=program-a')).status,403)
    actor={...actor,emailVerifiedAt:new Date()}
    assert.equal((await get('programId=program-b')).status,404)
    assert.equal((await get('programId=program-a&page=-1')).status,400)
    assert.equal(calls.length,0)
    const good=await get('programId=program-a&page=2&userId=other')
    assert.equal(good.status,200)
    assert.equal(good.headers.get('Cache-Control'),'private, no-store')
    assert.deepEqual(await good.json(),{papers:[{id:'pdf-a',title:'الملف الأصلي'}],more:false})
    assert.equal(calls[0].where.programId,'program-a')
    assert.deepEqual(calls[0].where.AND[0],{verifiedBookScope:'student-a'})
    assert.equal(calls[0].where.AND[1].OR[0].mimeType,'application/pdf')
    assert.deepEqual(calls[0].select,{id:true,title:true})
    assert.equal(calls[0].skip,24)
    fail=true
    assert.equal((await get('programId=program-a')).status,503)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode!==0)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
