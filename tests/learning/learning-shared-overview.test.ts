import {expect,test} from 'bun:test'
import {overviewQuery,overviewPlanScope,safeAuditProjection} from '../../src/lib/learning-overview-policy'
const query=(s:string)=>overviewQuery(new URLSearchParams('programId=p&'+s))
test('UTC inclusive end day, strict invalid dates and stable cursor',()=>{
  expect(query('from=2028-02-29&until=2028-02-29').until?.toISOString()).toBe('2028-03-01T00:00:00.000Z')
  for(const s of ['from=2027-02-29','from=2027-02-02&until=2027-02-01','action=BOGUS','beforeId=x','beforeTime=no&beforeId=x'])expect(()=>query(s)).toThrow()
  expect(query('beforeId=x&beforeTime=2027-02-01T00:00:00.000Z').before?.id).toBe('x')
})
test('plan scope is closed to extra lecturer and student; supervisor bound to own id',()=>{
  expect(overviewPlanScope({id:'x',role:'SUPERVISOR'},'p')).toEqual({programId:'p',supervisorId:'x'})
  expect(overviewPlanScope({id:'x',role:'ADMIN'},'p')).toEqual({programId:'p'})
  for(const role of ['LECTURER','STUDENT'])expect(overviewPlanScope({id:'x',role},'p')).toBeNull()
})
test('historical logs do not expose meeting, private freeform, arbitrary prior values or raw JSON',()=>{
  const dirty={url:'https://secret.test',note:'private',previousRevision:3,nextRevision:4,status:'my secret',previousStatus:'DRAFT',reason:'sensitive',action:'approve'}
  expect(safeAuditProjection('LEARNING_PLAN_UPDATED',JSON.stringify(dirty))).toEqual({previous:['الإصدار: 3','DRAFT'],next:['الإصدار: 4'],operation:'اعتماد',reason:null})
  expect(safeAuditProjection('LEARNING_MATERIAL_UPDATED','bad JSON').next).toEqual([])
  expect(safeAuditProjection('LEARNING_COHORT_AMENDMENT_RETURNED',JSON.stringify({reason:'token=secret',before:{minimumStudents:3},proposed:{minimumStudents:4}}))).toEqual({previous:['الحد الأدنى: 3'],next:['الحد الأدنى: 4'],reason:null,operation:null})
  expect(safeAuditProjection('LEARNING_COHORT_AMENDMENT_RETURNED','{"reason":"راجع الحد الأدنى"}').reason).toBe('راجع الحد الأدنى')
})
test('shows the scoped lifecycle audit receipt and suppresses credential-like reasons',()=>{
  const from='2030-01-01T10:00:00.000Z'
  expect(safeAuditProjection('LEARNING_COHORT_AMENDMENT_APPROVED',JSON.stringify({action:'postpone',previousStatus:'SCHEDULE_APPROVED',status:'COLLECTING',from,to:null,reason:'تأجل تجهيز القاعة'}))).toEqual({
    operation:'تأجيل',previous:['SCHEDULE_APPROVED',from],next:['COLLECTING'],reason:'تأجل تجهيز القاعة',
  })
  expect(safeAuditProjection('LEARNING_COHORT_UPDATED',JSON.stringify({action:'cancel',previousStatus:'COLLECTING',status:'CANCELLED',reason:'لم يبدأ البرنامج'})).reason).toBe('لم يبدأ البرنامج')
  expect(safeAuditProjection('LEARNING_COHORT_UPDATED',JSON.stringify({action:'cancel',reason:'https://example.test'})).reason).toBeNull()
  expect(safeAuditProjection('LEARNING_COHORT_UPDATED',JSON.stringify({action:'addWaiting',reason:'هذا الحقل خارج عرض التدقيق'})).reason).toBeNull()
})
test('material handoff audit shows only approved labels, revisions and sanitized reasons',()=>{
  const event={action:'assignIntake',previousRevision:4,nextRevision:5,before:{lecturerId:'secret-before'},next:{sourceBookId:'secret-after'},reason:'تسليم مادة الدفعة'}
  expect(safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify(event))).toEqual({
    previous:['الإصدار: 4'],next:['الإصدار: 5'],operation:'تكليف بتسليم المادة',reason:'تسليم مادة الدفعة',
  })
  expect(safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify({...event,action:'clearIntake',reason:'token=internal'})).reason).toBeNull()
})

test('material availability audit distinguishes recorded scope from missing historical state',()=>{
  const at='2030-01-01T10:00:00.000Z'
  const event={action:'release',previousRevision:3,releasedAt:at,releaseCohortId:null,providerUrl:'https://secret.example'}
  const carry=safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify(event))
  expect(carry).toEqual({previous:['الإصدار: 3'],next:['متاحة للبرنامج',at],operation:'إتاحة المادة',reason:null})
  const unknown=safeAuditProjection('LEARNING_MATERIAL_UPDATED',JSON.stringify({action:'withdraw',previousReleasedAt:'malformed',releasedAt:null,releaseCohortId:null}))
  expect(unknown).toEqual({previous:[],next:['غير متاحة'],operation:'سحب الإتاحة',reason:null})
})

test('historical scheduling audit displays the recorded date without inventing a previous date',()=>{
  const at='2030-01-01T10:00:00.000Z'
  expect(safeAuditProjection('LEARNING_COHORT_UPDATED',JSON.stringify({
    action:'recommend',previousRevision:3,previousStatus:'COLLECTING',status:'RECOMMENDED',scheduledStartAt:at,
  }))).toEqual({previous:['الإصدار: 3','COLLECTING'],next:['RECOMMENDED',at],operation:'توصية',reason:null})
})

test('historic plan approval shows the recorded status and never a credential-like return reason',()=>{
  expect(safeAuditProjection('LEARNING_PLAN_UPDATED', JSON.stringify({
    action:'approve',previousRevision:3,nextRevision:4,previousStatus:'SUBMITTED',nextStatus:'APPROVED',
  }))).toEqual({previous:['الإصدار: 3','SUBMITTED'],next:['الإصدار: 4','APPROVED'],operation:'اعتماد',reason:null})
  expect(safeAuditProjection('LEARNING_PLAN_RETURNED', JSON.stringify({
    action:'return',previousStatus:'SUBMITTED',nextStatus:'DRAFT',reason:'token=do-not-display',
  }))).toEqual({previous:['SUBMITTED'],next:['DRAFT'],operation:'إعادة للتعديل',reason:null})
})
