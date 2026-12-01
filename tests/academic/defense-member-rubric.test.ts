import { expect, test } from 'bun:test'
import { MEMBER_RUBRIC_VERSION, parseMemberRubric, eligibleDefenseEvaluators, aggregateMemberEvaluations } from '@/lib/defense-member-rubric'
test('human rubric requires every finite criterion and preserves existing weights',()=>{
  expect(parseMemberRubric({ methodology:10,results:0,contribution:0,literature:0,presentation:0 })?.score).toBe(25)
  expect(parseMemberRubric({ methodology:10 })).toBeNull()
  expect(parseMemberRubric({ methodology:11,results:0,contribution:0,literature:0,presentation:0 })).toBeNull()
  expect(parseMemberRubric({ methodology:10,results:0,contribution:0,literature:0,presentation:0,ai:10 })).toBeNull()
})
test('aggregate includes only members attested at both phases and every independent rubric',()=>{
  const session={ committeeRevision:2,quorum:2,chairUserId:'a',members:[{userId:'a'},{userId:'b'},{userId:'c'}],attendanceEvents:[
    {phase:'START',studentPresent:true,committeeRevision:2,memberUserIds:['a','b','c']},
    {phase:'END',studentPresent:true,committeeRevision:2,memberUserIds:['a','b']},
  ]}
  const ids=eligibleDefenseEvaluators(session)
  expect(ids).toEqual(['a','b'])
  expect(eligibleDefenseEvaluators({...session,quorum:3})).toEqual([])
  const row=(userId:string,n:number)=>({id:'row-'+userId,userId,rubricVersion:MEMBER_RUBRIC_VERSION,committeeRevision:2,lifecycleRevision:4,
    score:n*10,criteria:{methodology:n,results:n,contribution:n,literature:n,presentation:n}})
  expect(aggregateMemberEvaluations(ids,[row('a',8)],2,4)).toBeNull()
  expect(aggregateMemberEvaluations(ids,[row('a',8),row('c',10)],2,4)).toBeNull()
  expect(aggregateMemberEvaluations(ids,[row('a',8),row('b',10)],2,4)).toEqual({score:90,evaluationIds:['row-a','row-b']})
  expect(aggregateMemberEvaluations(ids,[row('a',8),{...row('b',10),score:1000}],2,4)).toBeNull()
})
