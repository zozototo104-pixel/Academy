import { expect, test } from 'bun:test'

test('director status readers require the current owner, programme, and execution evidence', () => {
  const run = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'owner'}, enabled=true, validCase=true, executedAt=null, executionRef=null, calls=0
    const caseDecidedAt=new Date('2026-12-01T08:00:00Z')
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/campus-director-eligibility',()=>({directorPreviewEnabled:()=>enabled}))
    mock.module('@/lib/campus-director-recommendations',()=>({directorRecommendationConfig:()=>enabled ? {} : null}))
    mock.module('@/lib/campus-director-read',()=>({
      directorMayOwnCase:owner=>owner.id!=='denied',
      readDirectorCases:async owner=>validCase&&owner.id==='owner' ?
        [{caseId:'case',type:'INSTALLMENT_REJECTED',programId:'p1',decidedAt:caseDecidedAt.toISOString()}] : []
    }))
    mock.module('@/lib/db',()=>({db:{
      campusDirectorBooking:{findFirst:async({where,select})=>{
        calls++
        assert.equal(where.ownerId,actor.id)
        assert.equal(where.activeOwnerId,actor.id)
        assert.deepEqual(where.state.in,['BOOKED','IN_SESSION'])
        assert.ok(where.endsAt.gt instanceof Date)
        assert.equal(select.summary,undefined)
        return {caseId:'case',caseType:'INSTALLMENT_REJECTED',caseDecidedAt,
          startsAt:new Date('2030-02-01T08:00:00Z'),state:'BOOKED'}
      }},
      campusDirectorRecommendation:{findFirst:async({where,select})=>{
        calls++
        assert.equal(where.ownerId,actor.id)
        assert.equal(select.rationale,undefined)
        return actor.id==='owner'&&where.programId==='p1' ? {status:'EXECUTED',executionRef,executedAt} : null
      }},
    }}))
    const {readCampusDirectorStatus}=await import('./src/lib/campus-director-status')
    const book=async p=>readCampusDirectorStatus('booking',p)
    const reco=async p=>readCampusDirectorStatus('recommendation',p)
    assert.equal((await book('p1')).record.state,'BOOKED')
    assert.equal((await book('p2')).record,null)
    validCase=false
    assert.equal((await book('p1')).record,null,'A newer or missing source case cancels the confirmation')
    assert.equal((await reco('p1')).record.state,'EXECUTION_UNVERIFIED')
    executedAt=new Date()
    executionRef='proof-not-for-composer'
    const verified=await reco('p1')
    assert.equal(verified.record.state,'EXECUTED')
    assert.doesNotMatch(JSON.stringify(verified),/proof-not-for-composer/)
    assert.equal((await reco('p2')).record,null)
    actor={id:'other'}
    assert.equal((await reco('p1')).record,null)
    assert.equal((await book('p1')).record,null)
    const before=calls
    actor={id:'denied'}
    assert.equal((await reco('p1')).status,'not_accessible')
    actor={id:'owner'}
    assert.equal((await book('bad/no')).status,'not_accessible')
    enabled=false
    assert.equal((await book('p1')).status,'not_accessible')
    assert.equal((await reco('p1')).status,'not_accessible')
    assert.equal(calls,before)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
