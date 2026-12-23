import {expect,test} from 'bun:test'
test('specific support targets intersect owner, campus, requested Gaza day and complaint type before ambiguity',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  const actor={id:'owner',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}
  const now=new Date('2026-12-23T08:00:00Z')
  const today=new Date('2026-12-22T22:00:00Z'),yesterday=new Date('2026-12-22T21:59:59Z')
  const row=(id,createdAt,subject)=>({id,status:'NEW',createdAt,subject,campusReply:null})
  let rows=[row('c'+'a'.repeat(24),today,'ordinary')]
  mock.module('@/lib/campus-access',()=>({accessUser:async()=>actor}))
  mock.module('@/lib/email-verification',()=>({shouldRequireEmailVerification:()=>false}))
  mock.module('@/lib/db',()=>({db:{humanHandoffRequest:{findMany:async({where,take,select})=>{
    assert.equal(where.requesterId,'owner');assert.equal(where.source,'CAMPUS');assert.equal(select.subject,undefined)
    return rows.filter(r=>(!where.createdAt||r.createdAt>=where.createdAt.gte&&r.createdAt<where.createdAt.lt)&&
      (!where.subject||r.subject.startsWith(where.subject.startsWith))&&(!where.NOT||!r.subject.startsWith(where.NOT.subject.startsWith))&&
      (!where.id||where.id.in.includes(r.id))).slice(0,take).map(({subject,...r})=>r)
  }}}}))
  const {campusSupportTarget}=await import('./src/lib/campus-support-target')
  const {readCampusSupportTicketFacts}=await import('./src/lib/campus-support-ticket-facts')
  const ask=q=>readCampusSupportTicketFacts(campusSupportTarget(q),undefined,now)
  assert.deepEqual(await ask('شو صار بتذكرة الدعم اللي فتحتها مبارح؟'),{status:'clarify'})
  assert.deepEqual(await ask('شو صار بشكوتي؟'),{status:'clarify'})
  assert.equal((await ask('شو صار بتذكرة الدعم اليوم؟')).rows.length,1)
  rows.push(row('c'+'b'.repeat(24),yesterday,'شكوى · QA'))
  assert.equal((await ask('شو صار بشكوتي مبارح؟')).rows[0].id,'c'+'b'.repeat(24))
  assert.equal((await ask('شو صار بتذكرة الدعم مبارح؟')).rows.length,1)
  rows.push(row('c'+'c'.repeat(24),yesterday,'شكوى · QA'))
  assert.deepEqual(await ask('شو صار بشكوتي مبارح؟'),{status:'clarify'})
  assert.equal(campusSupportTarget('كم طلبات الدعم مبارح؟').kind,'clarify')
  assert.equal(campusSupportTarget('شو صار بتذكرتي قبل أسبوع؟').kind,'clarify')
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
