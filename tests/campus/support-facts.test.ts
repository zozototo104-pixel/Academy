import { expect, test } from 'bun:test'

test('campus support facts report only the caller’s private counts and distinguish absence from read failure', () => {
  const result = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor = { id:'account-a', status:'ACTIVE',role:'VISITOR', emailVerifiedAt:new Date() }
    let calls=0, fail=false
    mock.module('@/lib/campus-access', () => ({ accessUser: async () => actor }))
    mock.module('@/lib/email-verification', () => ({ shouldRequireEmailVerification: user => ['VISITOR','STUDENT'].includes(user.role) && !user.emailVerifiedAt }))
    mock.module('@/lib/db', () => ({ db: { $queryRaw: async (sql,...params) => {
      calls++
      assert.match(sql.join('?'), /t\."requesterId" = \?/)
      assert.match(sql.join('?'), /t\."source" = \?/)
      assert.match(sql.join('?'), /COUNT\(r\."ticketId"\)/)
      assert.match(sql.join('?'), /COUNT\(\*\)/)
      assert.deepEqual(params,['شكوى · %',actor.id,'CAMPUS',params[3],'شكوى · %',params[3]])
      if(fail) throw Error('fixture private database message')
      if(actor.id!=='account-a') return []
      return [{kind:'complaints',status:'NEW',total:2,replied:0},{kind:'requests',status:'CONTACTED',total:3,replied:1},
        {kind:'requests',status:'LEGACY_UNKNOWN',total:1,replied:0},{kind:'complaints',status:'CLOSED',total:1,replied:1}].filter(row=>params[3]==='all'||row.kind===params[3])
    } } }))
    const { readCampusSupportFacts }= await import('./src/lib/campus-support-facts.ts')
    const a = await readCampusSupportFacts()
    assert.equal(a.status,'ok')
    assert.deepEqual(a.facts,{
      requests:{new:0,inProgress:0,contacted:3,closed:0,other:1,writtenReplies:1},
      complaints:{new:2,inProgress:0,contacted:0,closed:1,other:0,writtenReplies:1},
    })
    const scoped={kind:'account',actorId:'account-a',role:'VISITOR',admissionIds:[],enrollmentIds:[]}
    const one=await readCampusSupportFacts(scoped,'complaints')
    assert.equal(one.facts.complaints.new,2)
    assert.ok(Object.values(one.facts.requests).every(n=>n===0))
    const output = JSON.stringify(a)
    for(const forbidden of ['account-a','LEGACY_UNKNOWN','id','body','subject','CAMPUS']) {
      assert.ok(!output.includes(forbidden),forbidden)
    }
    actor={...actor,id:'account-b',role:'ADMIN'}
    const deniedCalls=calls
    assert.deepEqual(await readCampusSupportFacts({kind:'account',actorId:'account-a',role:'VISITOR',admissionIds:[],enrollmentIds:[]}),{status:'not_accessible'})
    assert.equal(calls,deniedCalls)
    const b=await readCampusSupportFacts({kind:'account',actorId:'account-b',role:'ADMIN',admissionIds:[],enrollmentIds:[]})
    assert.equal(b.status,'ok')
    assert.ok(Object.values(b.facts.requests).every(n=>n===0))
    fail=true
    assert.deepEqual(await readCampusSupportFacts(),{status:'unavailable'})
    const queried=calls
    for(const notAllowed of [null,{...actor,role:'VISITOR',emailVerifiedAt:null},{...actor,status:'DISABLED'}]){
      actor=notAllowed
      assert.deepEqual(await readCampusSupportFacts(),{status:'not_accessible'})
    }
    assert.equal(calls,queried)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: '' })
})
