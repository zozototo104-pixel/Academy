import { expect, test } from 'bun:test'

// Isolate Prisma mocks from other suites. Use the actual supervisor program
// scope and cohort guards, not a mocked "allowed" boolean.
test('only the current proposer can establish their exact rejected decision', () => {
  const child = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const now=new Date(5000), decided=new Date(2000)
    const old={id:'old',programId:'p',supervisorId:'sup',unitId:'u',kind:'EDIT',
      status:'REJECTED',createdAt:new Date(1000),resolvedAt:decided,resolvedById:'admin',details:'private'}
    const later={...old,id:'later',status:'APPROVED',resolvedAt:new Date(3000)}
    const proposals=[old,later]
    let active=true, assigned=true, common=true, role='SUPERVISOR'
    const store={
      user:{findUnique:async({where})=>({id:where.id,role,status:active?'ACTIVE':'DISABLED'}),
        findFirst:async({where})=>where.id==='admin'&&where.role==='ADMIN'?{id:'admin'}:null},
      admissionApplication:{findMany:async({where})=>assigned&&where.supervisorId==='sup'?[{programId:'p'}]:[]},
      lectureSeries:{findMany:async({where})=>{assert.equal(where.cohortId,null);return []}},
      unit:{findFirst:async({where})=>common&&where.id==='u'&&where.programId==='p'&&where.cohortCurriculumVersionId===null?{id:'u'}:null},
      supervisorUnitProposal:{
        findFirst:async({where})=>proposals.find(r=>r.id===where.id&&r.supervisorId===where.supervisorId&&r.programId===where.programId),
        findMany:async({where})=>proposals.filter(r=>r.status===where.status&&r.programId===where.programId&&r.supervisorId===where.supervisorId)
      }
    }
    mock.module('@/lib/db',()=>({db:store}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>{throw Error('not a session')}}))
    const {readDirectorAcademicEvidence:read,readRejectedUnitProposals:list}=await import('./src/lib/campus-director-academic-evidence')
    const query={ownerId:'sup',caseId:'old',programId:'p',source:'UNIT_PROPOSAL'}
    const lookup=(patch={})=>read({...query,...patch},store,now)
    const proof=await lookup({caseDecidedAt:decided})
    assert.deepEqual(proof,{source:'UNIT_PROPOSAL',state:'REJECTED',execution:null,
      rejection:{caseId:'old',caseType:'UNIT_PROPOSAL_REJECTED',programId:'p',caseDecidedAt:decided}})
    assert.deepEqual(await list('sup','p',store,now),[proof.rejection])
    assert.deepEqual(await lookup({caseId:'later'}),{source:'UNIT_PROPOSAL',state:'APPROVED',rejection:null,execution:null})
    for(const patch of [{caseDecidedAt:new Date(3000)},{caseDecidedAt:new Date(NaN)},{unitId:'x'},{cohortId:'another'},
      {ownerId:'other'},{programId:'other'},{caseId:'missing'},{semester:1}])assert.equal(await lookup(patch),null)
    for(const change of [{resolvedAt:null},{resolvedAt:new Date(6000)},{resolvedAt:new Date(5)},{resolvedById:'sup'},{resolvedById:'other'},{kind:'FAKE'}]){
      const saved={...old};Object.assign(old,change);assert.equal(await lookup(),null);Object.assign(old,saved)
    }
    common=false;assert.equal(await lookup(),null);common=true
    assigned=false;assert.equal(await lookup(),null);assert.deepEqual(await list('sup','p',store),[]);assigned=true
    active=false;assert.equal(await lookup(),null);active=true
    role='ADMIN';assert.equal(await lookup(),null);role='SUPERVISOR'
    Object.assign(later,{status:'PENDING',resolvedById:null,resolvedAt:null,kind:'ADD',unitId:null})
    assert.equal((await lookup({caseId:'later'})).state,'PENDING')
    assert.deepEqual(await lookup(),proof)
    store.supervisorUnitProposal.findFirst=async()=>{throw Error('database unavailable')}
    await assert.rejects(lookup(),/database unavailable/)
  `])
  if (child.exitCode) throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
