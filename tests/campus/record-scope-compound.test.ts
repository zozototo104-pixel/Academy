import { expect,test } from 'bun:test'
import { campusRequestPlan } from '../../src/lib/campus-request-plan'

test('public inventory and personal entitlement remain independent when conjunctions and scope phrasing vary',()=>{
  const publicRequests=['أي منح متوفرة عندكم','شو في منح مفتوحة هالفترة','عروض المنح الحالية']
  const personalRequests=['منحتي بتغطي الفصل القادم','شو وضع إعفائي']
  for(const a of publicRequests) for(const b of personalRequests){
    for(const parts of [[a,b],[b,a]]){
      const result=campusRequestPlan(parts.join(' و')+'؟')
      expect(result.complete).toBeTrue()
      expect(result.clauses.map(c=>c.operation)).toEqual(parts[0]===a?['offers','status']:['status','offers'])
    }
  }
})
