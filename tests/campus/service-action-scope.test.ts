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

test('personal complaint and report follow-ups retain their owner across office entry points', () => {
  for (const question of ['شو صار ببلاغي؟','ردّوا على شكواي؟','تذكرتي بالدعم وين وصلت؟','شو صار بشكوتي؟','في رد على البلاغ؟']) {
    for (const desk of ['support','reception'] as const) {
      for (const role of ['GUEST','VISITOR','STUDENT','SUPERVISOR','ADMIN','UNVERIFIED','DISABLED']) {
        const admin = role === 'ADMIN'
        const reply = answerCampusQuestion({desk,question},{role,admin,name:'QA',cards:[],programs:[],
          staffSummary:admin || role === 'SUPERVISOR' ? 'QA' : undefined})
        const targets = reply?.actions?.map(a=>a.href) ?? []
        if (role==='DISABLED' || role==='UNVERIFIED') {
          expect(targets).not.toContain('/campus#review')
          expect(targets).not.toContain('/admin?tab=campus&section=requests')
        } else {
          expect(targets).toEqual([admin ? '/admin?tab=campus&section=requests' : role==='GUEST' ? '/contact' : '/campus#review'])
        }
      }
    }
  }
  const inbox = answerCampusQuestion({desk:'support',question:'في رد على البلاغ؟'},{
    role:'ADMIN',admin:true,name:'QA',cards:[],programs:[],staffSummary:'QA',staffFacts:{requests:'طلبات المقر المفتوحة 17'},
  })
  expect(inbox?.answer).toContain('طلبات المقر المفتوحة 17')
  expect(inbox?.actions?.[0].href).toBe('/admin?tab=campus&section=requests')
  for (const q of ['شو صار بطلبي للقبول؟','طلب مراجعة درجتي','كيف أكتب بلاغة عربية؟','نسيت تذكرتي للسفر']) {
    expect(actions('STUDENT',q) ?? []).not.toEqual(['/campus#review'])
  }
})
