import {expect,test} from 'bun:test'
import {registerCampusSourceGuard,blockedCampusSourcePositions,type CampusSourceGuard} from '../../src/lib/campus-source-guards'
test('shared source guard rechecks once per phase; different guards and independent clauses retain their own authority',async()=>{
  const a={tool:'supervisor.students',scope:'s'},b={tool:'reviews.status',scope:'r'}
  const clauses=[{index:1,state:'resolved' as const,operations:[a]},{index:2,state:'resolved' as const,operations:[a,b]},
    {index:3,state:'resolved' as const,operations:[{tool:'support.status',scope:'own'}]},{index:4,state:'resolved' as const,operations:[b]}]
  const positions=new Map<number,CampusSourceGuard[]>()
  let calls=0,changed=false
  registerCampusSourceGuard(positions,clauses,a,async()=>{calls++;return changed?{outcome:'unavailable',reason:'reassignment'}:undefined})
  registerCampusSourceGuard(positions,clauses,b,async()=>undefined)
  expect((await blockedCampusSourcePositions(positions)).size).toBe(0)
  expect(calls).toBe(1)
  changed=true
  const blocked=await blockedCampusSourcePositions(positions)
  expect([...blocked.keys()]).toEqual([1,2])
  expect(calls).toBe(2)
  expect(blocked.has(3)).toBe(false)
  expect(blocked.has(4)).toBe(false)
})
