import {expect,test} from 'bun:test'
import {campusSupervisorCountFields} from '@/lib/campus-supervisor-fields'

test('supervisor thesis fields count only the requested official stage and same assigned owner/programme pair',()=>{
  expect(campusSupervisorCountFields('كم بحث تخرج مكتمل عندي؟')).toEqual(['approvedTheses'])
  expect(campusSupervisorCountFields('كم بحث تخرج يحتاج تعديل؟')).toEqual(['revisionTheses'])
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const actor={id:'sup',role:'SUPERVISOR',status:'ACTIVE',email:'sup@example.test'}
    const pairs=[{userId:'s1',programId:'p1'},{userId:'s2',programId:'p2'}]
    let calls=[],valid=true
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:valid?pairs:[]})}))
    mock.module('@/lib/db',()=>({db:{thesisSubmission:{count:async({where})=>{
      calls.push(where)
      assert.deepEqual(where.OR,[{userId:'s1',admission:{is:{userId:'s1',programId:'p1'}}}])
      if(where.status?.in?.includes('RESULT_APPROVED'))return 2
      if(where.status?.in?.includes('FINAL_NEEDS_REVISION'))return 3
      return 7
    }}}}))
    const {campusSupervisorRosterDigest}=await import('./src/lib/campus-read-binding')
    const {readCampusSupervisorFields}=await import('./src/lib/campus-supervisor-facts')
    const scope={kind:'programme',programId:'p1',actorId:'sup',role:'SUPERVISOR',enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
    const approved=await readCampusSupervisorFields(['approvedTheses'],scope)
    assert.deepEqual(approved,{status:'ok',counts:{approvedTheses:2}})
    assert.deepEqual(calls.map(w=>w.status.in),[['RESULT_APPROVED']])
    const revisions=await readCampusSupervisorFields(['revisionTheses'],scope)
    assert.deepEqual(revisions,{status:'ok',counts:{revisionTheses:3}})
    assert.deepEqual(calls[1].status.in,['NEEDS_REVISION','PLAN_NEEDS_REVISION','FINAL_NEEDS_REVISION'])
    const all=await readCampusSupervisorFields(['assignedTheses'],scope);assert.deepEqual(all,{status:'ok',counts:{assignedTheses:7}});assert.equal(calls[2].status,undefined)
    valid=false;const before=calls.length;assert.equal((await readCampusSupervisorFields(['approvedTheses'],scope)).status,'not_accessible');assert.equal(calls.length,before)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
