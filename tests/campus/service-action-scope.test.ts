import {expect,test} from 'bun:test'
import {answerCampusQuestion} from '../../src/lib/campus-talk'
import type {CampusContext} from '../../src/lib/campus-context'

function actions(role:CampusContext['role'],question:string){
  const result=answerCampusQuestion({desk:'reception',question},{role,name:role==='GUEST'?null:'QA',cards:[],programs:[]})
  return result?.actions?.map(action=>action.href)
}

for(const role of ['GUEST','VISITOR'] as const){
  test(role+' can verify a certificate and explore thesis programmes without a student dashboard',()=>{
    expect(actions(role,'شو وضع رسالتي وشهادتي؟')).toEqual(['/verify','/apply'])
    expect(actions(role,'شو وضع فواتيري؟')).toEqual(['/contact'])
    expect(actions(role,'شهادتي وفاتورتي')).toEqual(['/verify','/contact'])
    expect(actions(role,'شهادتي')).toEqual(['/verify'])
  })
}
test('support follow-up uses the existing review panel for signed-in users',()=>{
  for(const role of ['VISITOR','STUDENT','SUPERVISOR'] as const){
    expect(actions(role,'شو صار بطلب الدعم؟')).toEqual(['/campus#review'])
    expect(actions(role,'هل في رد على تذكرة الدعم؟')).toEqual(['/campus#review'])
  }
  expect(actions('GUEST','شو صار بطلب الدعم؟')).toEqual(['/contact'])
  expect(actions('UNVERIFIED','شو صار بطلب الدعم؟')).not.toContain('/campus#review')
  expect(actions('DISABLED','شو صار بطلب الدعم؟')).not.toContain('/campus#review')
  expect(actions('STUDENT','شهادتي')).toContain('/dashboard?tab=certs')
})
