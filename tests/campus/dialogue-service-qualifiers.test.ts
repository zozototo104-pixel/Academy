import {describe,expect,test} from 'bun:test'
import {prepareCampusSupportReferenceEvidence as prepare,resolveCampusServiceQualifier as resolve} from '../../src/lib/campus-dialogue-service-qualifiers'

const a='c'+'a'.repeat(24),b='c'+'b'.repeat(24),c='c'+'c'.repeat(24),d='c'+'d'.repeat(24)
const noRefs=prepare('حديث جديد').local
describe('typed model service qualifiers (local only)',()=>{
  test('returns numbered slot metadata without duplicating raw identifiers or editing the original user text',()=>{
    const evidence=prepare('وصلني '+a+' ثم '+b+' و'+a,'البلاغ '+c)
    expect(evidence.model.currentSlots).toEqual([1,2])
    expect(evidence.model.currentReferenceCount).toBe(2)
    expect(evidence.model.previousSingleReference).toBe(true)
    expect(JSON.stringify(evidence.model)).not.toContain(a)
    expect(JSON.stringify(evidence.model)).not.toContain(b)
    expect(JSON.stringify(evidence.model)).not.toContain(c)
    expect(evidence.local.current).toEqual([a,b])
  })
  test('model selects specific current references and exact supported qualifiers',()=>{
    const evidence=prepare('من هذول '+a+' و'+b).local
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'current',slots:[2,1]},day:'yesterday',category:'complaints'},evidence))
      .toEqual({service:'support.status',kind:'specific',target:{kind:'specific',references:[b,a],day:'yesterday',category:'complaints'}})
  })
  test('new phrasing continuation can resolve only actual single antecedent',()=>{
    const evidence=prepare('وطمني وين وصلت؟','هذا اللي قدمته '+a).local
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'previous'}},evidence))
      .toEqual({service:'support.status',kind:'specific',target:{kind:'specific',references:[a]}})
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'previous'}},prepare('شو صار؟','قديم '+a+' و'+b).local)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'previous'}},noRefs)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'previous'}},prepare(b,a).local)).toBeUndefined()
  })
  test('opaque slots reject fabricated ID, extra args, partial, duplicate, malformed or too many targets',()=>{
    const evidence=prepare(a+' و '+b).local
    for(const reference of [
      {source:'current',slots:[1]}, {source:'current',slots:[1,3]}, {source:'current',slots:[1,1]},
      {source:'current',slots:[1,'2']}, {source:'current',slots:[1,2],id:c},
      {source:'current',slots:[1,2],requesterId:'other'}, {source:'previous',id:a},
      {source:'unspecified'}, {source:'current',slots:[0,1]},
    ]) expect(resolve('support.status','account',{kind:'specific',reference},evidence)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'current',slots:[1,2,3,4]}},prepare([a,b,c,d].join(' ')).local)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'current',slots:[1,2]},day:'last-week'},evidence)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'current',slots:[1,2]},day:undefined},evidence)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'current',slots:[1,2]},category:'all'},evidence)).toBeUndefined()
  })
  test('aggregate and unnamed specific stay narrow, never silently omit supplied target',()=>{
    expect(resolve('support.status','account',{kind:'aggregate',category:'requests'},noRefs)).toEqual({service:'support.status',kind:'aggregate',category:'requests'})
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'unspecified'},day:'today'},noRefs)).toEqual({service:'support.status',kind:'specific',target:{kind:'specific',references:[],day:'today'}})
    for(const scope of ['programme','public'] as const) expect(resolve('support.status',scope,{kind:'aggregate',category:'all'},noRefs)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'aggregate',category:'all',day:'today'},noRefs)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'aggregate',category:'all'},prepare(a).local)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'specific',reference:{source:'unspecified'}},prepare('متابعة',a).local)).toBeUndefined()
    expect(resolve('support.status','account',{kind:'aggregate',category:'all'})).toBeUndefined()
  })
  test('director policy, case, booking and recommendation have exact independent purpose/scope',()=>{
    expect(resolve('director.case','public',{kind:'procedure'})).toEqual({service:'director.case',kind:'procedure'})
    for(const kind of ['case','booking','recommendation'] as const) {
      for(const scope of ['account','programme'] as const) expect(resolve('director.case',scope,{kind})).toEqual({service:'director.case',kind})
      expect(resolve('director.case','public',{kind})).toBeUndefined()
    }
    expect(resolve('director.case','account',{kind:'procedure'})).toBeUndefined()
    for(const v of [{kind:'booking',caseId:a},{kind:'execute'},{kind:'recommendation',approved:true},{kind:'case',programmeId:a},{}]) expect(resolve('director.case','account',v)).toBeUndefined()
  })
  test('meeting personal invite is account only, adviser programme scoped and no join capability',()=>{
    for(const kind of ['all','personal','advisor'] as const) expect(resolve('meetings.schedule','account',{kind})).toEqual({service:'meetings.schedule',kind})
    expect(resolve('meetings.schedule','programme',{kind:'advisor'})).toEqual({service:'meetings.schedule',kind:'advisor'})
    for(const kind of ['all','personal','advisor'] as const) expect(resolve('meetings.schedule','public',{kind})).toBeUndefined()
    for(const kind of ['all','personal']) expect(resolve('meetings.schedule','programme',{kind})).toBeUndefined()
    for(const v of [{kind:'personal',meetingId:a},{kind:'personal',join:true},{kind:'advisor',hostId:b},{kind:'join'},null,[]]) expect(resolve('meetings.schedule','account',v)).toBeUndefined()
  })
})
