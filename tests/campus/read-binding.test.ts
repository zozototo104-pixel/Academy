import {expect,test} from 'bun:test'
import {createCampusReadRegistry,type CampusReadBinding} from '../../src/lib/campus-read-binding'
const student:CampusReadBinding={actorId:'owner-a',role:'STUDENT',enrolled:[{programId:'p1',enrollmentId:'en-a'}],
  admissions:[{programId:'p1',admissionId:'ad-current'},{programId:'p1',admissionId:'ad-old'},{programId:'p2',admissionId:'ad-waiting'}],publicProgramIds:['p1','public-p']}
test('a programme scope records only its verified enrolment and admissions, never another programme or actor',()=>{
  const registry=createCampusReadRegistry(student)
  const scope=registry.scope({kind:'programme',programId:'p1'})!
  expect(scope).toBeTruthy()
  expect(registry.verified(scope)).toEqual({kind:'programme',actorId:'owner-a',role:'STUDENT',programId:'p1',enrollmentIds:['en-a'],enrollmentPairs:[{enrollmentId:'en-a',programId:'p1'}],admissionIds:['ad-current','ad-old']})
  expect(registry.scope({kind:'programme',programId:'p1'})).toBe(scope)
  expect(registry.verified(registry.scope({kind:'programme',programId:'p2'})!)?.enrollmentIds).toEqual([])
  expect(registry.verified(registry.scope({kind:'programme',programId:'p2'})!)?.admissionIds).toEqual(['ad-waiting'])
  expect(registry.scope({kind:'programme',programId:'public-p'})).toBeUndefined()
  expect(scope).not.toMatch(/owner-a|en-a|ad-current|p1/)
})
test('request-local opaque scopes cannot be replayed across another request or actor',()=>{
  const first=createCampusReadRegistry(student),later=createCampusReadRegistry(student)
  const other=createCampusReadRegistry({...student,actorId:'owner-b'})
  const token=first.scope({kind:'programme',programId:'p1'})!
  expect(later.scope({kind:'programme',programId:'p1'})).not.toBe(token)
  expect(later.verified(token)).toBeUndefined()
  expect(other.verified(token)).toBeUndefined()
  expect(first.verified('client-invented-token')).toBeUndefined()
})
test('an account or public scope never silently grants a private programme',()=>{
  const guest=createCampusReadRegistry({actorId:null,role:'GUEST',enrolled:[],admissions:[],publicProgramIds:['public-p']})
  expect(guest.scope({kind:'account'})).toBeUndefined()
  expect(guest.scope({kind:'programme',programId:'public-p'})).toBeUndefined()
  expect(guest.scope({kind:'public',programId:'missing'})).toBeUndefined()
  expect(guest.verified(guest.scope({kind:'public',programId:'public-p'})!)?.actorId).toBeNull()
  const staff=createCampusReadRegistry({...student,actorId:'staff',role:'SUPERVISOR'})
  expect(staff.scope({kind:'programme',programId:'p1'})).toBeUndefined()
  expect(staff.verified(staff.scope({kind:'account'})!)?.role).toBe('SUPERVISOR')
})

test('the account scope is a frozen authority snapshot and a later context mutation cannot broaden it',()=>{
  const enrolled=[{programId:'p1',enrollmentId:'en-a'}]
  const registry=createCampusReadRegistry({...student,enrolled})
  enrolled.push({programId:'intruder',enrollmentId:'en-other'})
  expect(registry.scope({kind:'programme',programId:'intruder'})).toBeUndefined()
  const account=registry.verified(registry.scope({kind:'account'})!)!
  expect(account.enrollmentIds).toEqual(['en-a'])
  expect(account.admissionIds).toEqual(['ad-current','ad-old','ad-waiting'])
  expect(Object.isFrozen(account)).toBe(true)
  expect(Object.isFrozen(account.enrollmentIds)).toBe(true)
  expect(Object.isFrozen(account.enrollmentPairs)).toBe(true)
  expect(Object.isFrozen(account.enrollmentPairs?.[0])).toBe(true)
})

test('request scope expires and explicit cleanup revokes all tokens without reuse',()=>{
  let now=100
  const registry=createCampusReadRegistry(student,{now:()=>now,deadlineMs:200})
  const token=registry.scope({kind:'programme',programId:'p1'})!
  now=199;expect(registry.verified(token)).toBeDefined()
  now=200;expect(registry.verified(token)).toBeUndefined()
  expect(registry.scope({kind:'programme',programId:'p1'})).toBeUndefined()
  const other=createCampusReadRegistry(student)
  const old=other.scope({kind:'account'})!
  other.dispose()
  expect(other.verified(old)).toBeUndefined()
  expect(other.scope({kind:'account'})).toBeUndefined()
})

test('direct certificate scope survives absent admission/registration without granting other record identifiers',()=>{
  const registry=createCampusReadRegistry({...student,enrolled:[],admissions:[],certificates:[{programId:'historical',certificateId:'owned-cert'}]})
  const scope=registry.verified(registry.scope({kind:'programme',programId:'historical'})!)!
  expect(scope.certificateIds).toEqual(['owned-cert'])
  expect(scope.admissionIds).toEqual([])
  expect(scope.enrollmentIds).toEqual([])
  expect(Object.isFrozen(scope.certificateIds)).toBe(true)
})

test('same actor with changed verified email cannot restore a bound private record',async()=>{
  const {campusActorEmailDigest,campusBoundActorMatches}=await import('../../src/lib/campus-read-binding')
  const actor={id:'owner-a',role:'STUDENT',status:'ACTIVE',email:'OWNER@EXAMPLE.TEST',emailVerifiedAt:new Date()}
  const binding=createCampusReadRegistry({...student,actorEmailDigest:campusActorEmailDigest(actor.email)})
  const scope=binding.verified(binding.scope({kind:'programme',programId:'p1'})!)!
  expect(campusBoundActorMatches(scope,{...actor,email:'owner@example.test'})).toBeTrue()
  expect(campusBoundActorMatches(scope,{...actor,email:'changed@example.test'})).toBeFalse()
})
