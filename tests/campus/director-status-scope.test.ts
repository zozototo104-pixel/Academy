import { expect, test } from 'bun:test'

test('director status readers require the current owner, programme, and execution evidence', () => {
  const run = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'owner'}, enabled=true, validCase=true, executedAt=null, executionRef=null, calls=0,timeReads=0, versionProgram='p1'
    const caseDecidedAt=new Date('2026-12-01T08:00:00Z')
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/campus-director-eligibility',()=>({directorPreviewEnabled:()=>enabled}))
    mock.module('@/lib/campus-director-recommendations',()=>({directorRecommendationConfig:()=>enabled ? {} : null}))
    mock.module('@/lib/campus-director-read',()=>({
      directorMayOwnCase:owner=>owner.id!=='denied',
      readDirectorCases:async owner=>validCase&&owner.id==='owner' ?
        [{caseId:'case',type:'INSTALLMENT_REJECTED',programId:'p1',decidedAt:caseDecidedAt.toISOString()}] : [],
      readDirectorCaseVersion:async(owner,booking)=>versionProgram&&owner.id==='owner'&&booking.caseId==='case' ?
        {programId:versionProgram} : null
    }))
    mock.module('@/lib/student-record-ownership',()=>({studentAdmissionOwnershipWhere:owner=>({userId:owner.id})}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async()=>[{programId:'p1'}]},
      admissionApplication:{findMany:async()=>[]},
      campusDirectorBooking:{findFirst:async({where,select})=>{
        calls++
        assert.equal(where.ownerId,actor.id)
        assert.equal(where.activeOwnerId,actor.id)
        assert.deepEqual(where.state.in,['BOOKED','IN_SESSION'])
        assert.ok(where.endsAt.gt instanceof Date)
        assert.equal(select.summary,undefined)
        if(select.startsAt)timeReads++
        if(actor.id!=='owner')return null
        return {id:'booking',caseId:'case',caseType:'INSTALLMENT_REJECTED',caseDecidedAt,
          startsAt:new Date('2030-02-01T08:00:00Z'),state:'BOOKED'}
      }},
      campusDirectorRecommendation:{findMany:async({where,select})=>{
        calls++
        assert.equal(where.ownerId,actor.id)
        assert.equal(select.rationale,undefined)
        assert.equal(select.executionRef,undefined)
        return actor.id==='owner'&&where.programId==='p1' ? [{id:'r1',programId:'p1'}] : []
      },findFirst:async({where,select})=>{calls++;assert.deepEqual(where,{id:'r1',ownerId:'owner',programId:'p1'});assert.equal(select.executionRef,true);return {status:'EXECUTED',executionRef,executedAt,programId:'p1'}}},
    }}))
    const {readCampusDirectorStatus}=await import('./src/lib/campus-director-status')
    const book=async p=>readCampusDirectorStatus('booking',p)
    const reco=async p=>readCampusDirectorStatus('recommendation',p)
    assert.equal((await book('p1')).record.state,'BOOKED');assert.equal(timeReads,1)
    const other=await book('p2');assert.equal(other.record,null);assert.equal(other.otherFileBooking,true)
    validCase=false
    // Restricted reader cannot see the case: targeted version check proves
    // it belongs to another programme without asserting its time.
    const provenOther=await book('p2')
    assert.equal(provenOther.record,null);assert.equal(provenOther.otherFileBooking,true)
    // Unverifiable linkage: active booking for the holder is still proven,
    // but neither programme nor time is asserted, and never "no booking".
    versionProgram=null
    const unlinked=await book('p1')
    assert.equal(unlinked.record,null);assert.equal(unlinked.activeBookingUnlinked,true)
    assert.equal(unlinked.otherFileBooking,undefined);assert.equal(timeReads,1)
    versionProgram='p1'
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
