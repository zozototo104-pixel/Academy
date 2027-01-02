import {expect,test} from 'bun:test'
test('bound tuition origin does not silently discard a competing or newly unverified admission',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  const scope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'p',admissionIds:['a','b'],enrollmentIds:['e']}
  const invalid={id:'a',email:'changed@example.test',payments:[],createdAt:new Date(1),_count:{payments:0}}
  let admissions=[invalid],extra=0,where
  const enrollment={id:'e',createdAt:new Date(2),academicStartedAt:null,admissionId:null,status:'ACTIVE',studyMode:'AI_SELF_STUDY'}
  const db={enrollment:{findMany:async()=>[enrollment]},payment:{count:async()=>extra,findMany:async()=>[]},
    learningWaitingRegistration:{findMany:async()=>[]},admissionApplication:{findMany:async spec=>{where=spec.where;return admissions}}}
  mock.module('@/lib/db',()=>({db}))
  const {resolveEnrollmentTuitionOrigin}=await import('./src/lib/tuition-installments')
  const input={userId:'owner',programId:'p',bound:{scope,email:'owner@example.test'}}
  await assert.rejects(resolveEnrollmentTuitionOrigin(db,input),/COHORT_FINANCE_ORIGIN_UNVERIFIED/)
  assert.equal(where.email,undefined)
  admissions=[{...invalid,email:'owner@example.test'}, {...invalid,id:'b'}]
  await assert.rejects(resolveEnrollmentTuitionOrigin(db,input),/COHORT_FINANCE_ORIGIN_UNVERIFIED/)
  admissions=[{...invalid,id:'new-after-capture',email:'owner@example.test'}]
  await assert.rejects(resolveEnrollmentTuitionOrigin(db,input),/COHORT_FINANCE_ORIGIN_UNVERIFIED/)
  admissions=[{...invalid,email:'owner@example.test'}]
  extra=1
  await assert.rejects(resolveEnrollmentTuitionOrigin(db,input),/COHORT_FINANCE_ORIGIN_UNVERIFIED/)
  extra=0
  assert.equal((await resolveEnrollmentTuitionOrigin(db,input)).admission.id,'a')
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
