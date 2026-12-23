import {test,expect} from 'bun:test'
import {registerCampusLibraryGuard,blockedCampusLibraryPositions,type CampusLibraryGuard} from '../../src/lib/campus-library-guards'
import type {CampusClauseRead} from '../../src/lib/campus-clause-source'

test('all shared and multi-operation library positions retain every guard before and after phrasing',async()=>{
  const search={tool:'library.search',scope:'private',target:'q'},explain={tool:'library.explain',scope:'public',target:'q'}
  const invoice={tool:'finance.invoices',scope:'private',target:'invoice'}
  const clauses:CampusClauseRead[]=[
    {index:1,state:'resolved',operations:[search,explain]},
    {index:2,state:'resolved',operations:[search]},
    {index:3,state:'resolved',operations:[invoice]},
  ]
  const guards=new Map<number,CampusLibraryGuard[]>()
  const scope={kind:'account' as const,actorId:'actor',role:'STUDENT',enrollmentIds:[],admissionIds:[]}
  registerCampusLibraryGuard(guards,clauses,search,{scope,entitled:true})
  registerCampusLibraryGuard(guards,clauses,explain,{scope:{...scope,kind:'public'},entitled:false})
  expect(guards.get(1)?.map(g=>g.entitled)).toEqual([true,false])
  const expired=await blockedCampusLibraryPositions(guards,async g=>g.entitled?{outcome:'denied',reason:'expired'}:undefined)
  expect([...expired.keys()]).toEqual([1,2])
  const blocked=await blockedCampusLibraryPositions(guards,async()=>({outcome:'denied',reason:'exam'}))
  expect([...blocked.keys()]).toEqual([1,2])
  expect(blocked.has(3)).toBe(false)
})
