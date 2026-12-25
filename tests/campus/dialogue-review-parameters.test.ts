import {expect,test} from 'bun:test'
import {parseCampusReviewParameters as parse,bindCampusReviewTarget as bind} from '@/lib/campus-dialogue-review-parameters'
import {createCampusReadRegistry,type CampusReadBinding} from '@/lib/campus-read-binding'
const binding:CampusReadBinding={actorId:'synthetic-owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'en-a'},{programId:'b',enrollmentId:'en-b'}],admissions:[{programId:'b',admissionId:'ad-b'},{programId:'waiting',admissionId:'ad-w'}],publicProgramIds:['foreign']}
const whole={family:'extension',purpose:'status',target:'unique',semester:null,programmeRef:'named'}
test('typed review parameters preserve canonical family, semester and list/count semantics',()=>{
  expect(parse('STUDENT','programme',whole)).toEqual({scope:'programme',programmeRef:'named',target:{family:'extension',semester:null}})
  expect(parse('STUDENT','programme',{...whole,semester:2,purpose:'count',target:'family',state:'REJECTED'})).toEqual({scope:'programme',programmeRef:'named',target:{family:'extension',semester:2,count:true,collection:true,state:'REJECTED'}})
  expect(parse('STUDENT','account',{family:'proof',purpose:'list',target:'family',semester:'any',state:'ACCEPTED'})).toEqual({scope:'account',target:{family:'proof',collection:true,state:'ACCEPTED'}})
  expect(parse('STUDENT','programme',{family:'final-grade',purpose:'status',target:'unique',semester:3,programmeRef:'only'})).toEqual({scope:'programme',programmeRef:'only',target:{family:'final-grade',semester:3}})
  expect(parse('STUDENT','account',{family:'reopen',purpose:'count',target:'family',semester:'any',state:'ARCHIVED'})).toEqual({scope:'account',target:{family:'reopen',count:true,collection:true,state:'ARCHIVED'}})
})
test('unsupported specific record, mutation, forged identity, semester and field shape fail closed',()=>{
  for(const bad of [
    {...whole,programmeRef:'raw-program-id'}, {...whole,programId:'b'}, {...whole,role:'ADMIN'},
    {...whole,target:'record',recordId:'x'}, {...whole,target:'unit',ordinal:2}, {...whole,attemptId:'x'},
    {...whole,purpose:'approve'}, {...whole,semester:4}, {...whole,semester:'2'}, {...whole,semester:[1,2]},
    {...whole,semester:undefined}, {...whole,state:'APPROVED'}, {...whole,purpose:'count'},
    {...whole,family:'proof'}, {...whole,family:'unit-grade',semester:3}, {...whole,family:'final-grade',semester:null},
    {...whole,purpose:'list',target:'family',state:'REVIEWED'}, {...whole,purpose:'list',target:'family',state:undefined},
    {...whole,decision:'APPROVED'}, {...whole,href:'/admin'}, {...whole,action:'submit'}, {...whole,family:'all'},
    {...whole,family:'toString'}, {...whole,scope:'account'}, null,[],
  ])expect(parse('STUDENT','programme',bad)).toBeUndefined()
  expect(parse('STUDENT','account',{family:'extension',purpose:'status',target:'unique',semester:null})).toBeUndefined()
  expect(parse('STUDENT','account',{family:'proof',purpose:'count',target:'family',semester:'any',state:'APPROVED'})).toBeUndefined()
  for(const role of ['GUEST','VISITOR','UNVERIFIED','DISABLED','SUPERVISOR','ADMIN'])expect(parse(role,'programme',whole)).toBeUndefined()
  expect(parse('STUDENT','public',whole)).toBeUndefined()
})
test('same request registry binds only the resolved programme and actor; waiting proof scope is not an academic enrollment',()=>{
  const registry=createCampusReadRegistry(binding)
  const a=registry.verified(registry.scope({kind:'programme',programId:'a'})!)!
  const b=registry.verified(registry.scope({kind:'programme',programId:'b'})!)!
  const waiting=registry.verified(registry.scope({kind:'programme',programId:'waiting'})!)!
  const account=registry.verified(registry.scope({kind:'account'})!)!
  const params=parse('STUDENT','programme',whole)!
  expect(bind(params,b,'b')).toEqual({status:'allowed',target:{family:'extension',semester:null}})
  expect(bind(params,a,'b')).toEqual({status:'clarify'})
  expect(bind(params,b)).toEqual({status:'clarify'})
  expect(bind(params,account,'b')).toEqual({status:'clarify'})
  expect(bind(params,waiting,'waiting')).toEqual({status:'denied'})
  expect(registry.scope({kind:'programme',programId:'foreign'})).toBeUndefined()
  const proof=parse('STUDENT','programme',{family:'proof',purpose:'count',target:'family',semester:'any',state:'REJECTED',programmeRef:'named'})!
  expect(bind(proof,waiting,'waiting')).toEqual({status:'allowed',target:{family:'proof',collection:true,count:true,state:'REJECTED'}})
  expect(bind(params,{...b,role:'ADMIN'},'b')).toEqual({status:'denied'})
  registry.dispose()
})
test('decoded target enters the unchanged official reader with exact family/semester, current owner and no other reads',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 let actor={id:'stu',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()},calls=0
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/db',()=>({db:{
  enrollment:{findMany:async({where})=>{assert.deepEqual(where,{id:{in:['en-b']},userId:'stu',programId:'b'});return [{id:'en-b',programId:'b'}]}},
  programExtensionRequest:{count:async({where})=>{calls++;assert.deepEqual(where,{userId:'stu',OR:[{enrollmentId:'en-b',programId:'b'}],status:'REJECTED',semester:2});return 7}}
 }}))
 const {parseCampusReviewParameters,bindCampusReviewTarget}=await import('./src/lib/campus-dialogue-review-parameters')
 const {readCampusStudentReviewTarget}=await import('./src/lib/campus-review-facts')
 const {createCampusReadRegistry}=await import('./src/lib/campus-read-binding')
 const registry=createCampusReadRegistry({actorId:'stu',role:'STUDENT',enrolled:[{programId:'b',enrollmentId:'en-b'}],admissions:[],publicProgramIds:[]})
 const bound=registry.verified(registry.scope({kind:'programme',programId:'b'}))
 const p=parseCampusReviewParameters('STUDENT','programme',{family:'extension',purpose:'count',target:'family',semester:2,state:'REJECTED',programmeRef:'only'})
 const resolved=bindCampusReviewTarget(p,bound,'b')
 assert.equal(resolved.status,'allowed')
 const result=await readCampusStudentReviewTarget(resolved.target,bound)
 assert.equal(result.status,'ok');assert.match(result.facts[0],/7/);assert.equal(calls,1)
 actor={...actor,id:'other'};assert.deepEqual(await readCampusStudentReviewTarget(resolved.target,bound),{status:'not_accessible'});assert.equal(calls,1)
 registry.dispose()
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
