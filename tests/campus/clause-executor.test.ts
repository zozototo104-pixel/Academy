import {expect,test} from 'bun:test'
import {executeCampusClauseReads} from '../../src/lib/campus-clause-executor'
import {campusBoundActorMatches,createCampusReadRegistry} from '../../src/lib/campus-read-binding'
import type {CampusClauseRead} from '../../src/lib/campus-clause-source'
const allowed=new Set(['finance.invoices','exams.list','training.plan'])
const registry=createCampusReadRegistry({actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[
  {programId:'a',enrollmentId:'en-a'},{programId:'b',enrollmentId:'en-b'}],admissions:[]})
const a=registry.scope({kind:'programme',programId:'a'})!,b=registry.scope({kind:'programme',programId:'b'})!
test('one read per operation+scope, never for unresolved or unverified target; failure does not widen a sibling',async()=>{
  const invoice={tool:'finance.invoices',scope:a}
  const clauses:CampusClauseRead[]=[
    {index:1,state:'clarify',operations:[invoice]},
    {index:2,state:'resolved',operations:[invoice]},
    {index:3,state:'excluded',operations:[{tool:'exams.list',scope:b}]},
    {index:4,state:'resolved',operations:[{tool:'training.plan',scope:b}]},
    {index:5,state:'resolved',operations:[invoice]},
    {index:6,state:'resolved',operations:[{tool:'finance.invoices',scope:'client-fake'}]},
  ]
  const calls:string[]=[]
  const result=await executeCampusClauseReads(clauses,allowed,registry.verified,async(op,scope)=>{
    calls.push(op.tool+':'+scope.programId)
    expect(scope.actorId).toBe('owner')
    if(op.tool==='training.plan')throw Error('synthetic unavailable')
    return {outcome:'answer',facts:['official invoice A']}
  })
  expect(calls.sort()).toEqual(['finance.invoices:a','training.plan:b'])
  expect(result.map(p=>p.results.map(r=>r.outcome))).toEqual([[],['answer'],[],['unavailable'],['answer'],['denied']])
  expect(result[1].results[0].facts).toEqual(['official invoice A'])
  expect(result[4].results[0].facts).toEqual(['official invoice A'])
})
test('malformed reader answer is unavailable, not empty; no authorized operations does not call any reader',async()=>{
  let calls=0
  const result=await executeCampusClauseReads([
    {index:1,state:'resolved',operations:[{tool:'exams.list',scope:a}]},
    {index:2,state:'resolved',operations:[{tool:'training.plan',scope:b}]},
  ],allowed,registry.verified,async op=>{
    calls++
    return op.tool==='exams.list'?{outcome:'answer',facts:[]}:{outcome:'empty',facts:[]}
  })
  expect(result.map(p=>p.results[0].outcome)).toEqual(['unavailable','empty'])
  expect(calls).toBe(2)
  const noReads=await executeCampusClauseReads([
    {index:1,state:'clarify',operations:[]},{index:2,state:'excluded',operations:[]},
  ],allowed,registry.verified,async()=>{calls++;return {outcome:'answer',facts:['wrong']}})
  expect(noReads.flatMap(p=>p.results)).toEqual([])
  expect(calls).toBe(2)
})

test('a captured private binding cannot authorize reads after session, role or email verification changed',async()=>{
  const before={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.test',emailVerifiedAt:new Date()}
  const clause:CampusClauseRead={index:1,state:'resolved',operations:[{tool:'finance.invoices',scope:a}]}
  let reads=0
  for(const user of [null,{...before,id:'other'},{...before,status:'SUSPENDED'},{...before,role:'ADMIN'},{...before,emailVerifiedAt:null},before]){
    const result=await executeCampusClauseReads([clause],allowed,registry.verified,async(_op,scope)=>{
      if(!campusBoundActorMatches(scope,user))return {outcome:'denied',facts:[]}
      reads++;return {outcome:'answer',facts:['verified']}
    })
    expect(result[0].results[0].outcome).toBe(user===before?'answer':'denied')
  }
  expect(reads).toBe(1)
})
