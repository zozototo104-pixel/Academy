import {describe,expect,test} from 'bun:test'
import {
  campusQualitativeClarification,
  selectCampusSharedUnderstanding,
  type CampusSharedComplete,
} from '@/lib/campus-shared-understanding'

const response=(decisions:unknown[])=>JSON.stringify({mode:'tools',decisions})

async function choose(q:string,role:string,complete:CampusSharedComplete){
  return selectCampusSharedUnderstanding(
    [{index:1,operationText:q,desk:'reception'}],role,complete,
    Date.now()+10000,undefined,{question:q})
}
// First call unknown, the one bounded repair stays unknown but names the
// missing dimension in the closed clarify descriptor. No third call.
function unknownThen(clarify:unknown){
  let calls=0
  const complete:CampusSharedComplete=async opts=>{
    calls++
    const raw=response([{index:1,text:JSON.parse(opts.history[0].text).clauses[0].text,
      polarity:'unknown',owner:'unknown',...(calls===2?{clarify}:{})}])
    opts.validate?.(raw);return raw
  }
  return {complete, calls:()=>calls}
}

describe('closed qualitative clarification when unknown remains',()=>{
  test('admin: missing source dimension between two authorized official sources',async()=>{
    const q='كم العدد عندكم؟'
    const {complete,calls}=unknownThen({dimension:'source',options:['admin.transactions','support.status']})
    const choice=await choose(q,'ADMIN',complete)
    expect(calls()).toBe(2)
    expect(choice.selections.size).toBe(0)
    expect(choice.blocked.get(1)).toBe('clarify')
    const descriptor=choice.clauseDecisions[0]?.clarification
    expect(descriptor).toEqual({dimension:'source',options:['admin.transactions','support.status']})
    const text=campusQualitativeClarification(descriptor!)
    expect(text).toContain('عدادات الإدارة')
    expect(text).toContain('تذاكر الدعم')
    expect(text).not.toMatch(/[0-9٠-٩]/)
    expect(text).not.toContain('حدّد الموضوع')
  })

  test('student: missing scope dimension between two official scopes',async()=>{
    const q='شو وضعي؟'
    const {complete,calls}=unknownThen({dimension:'scope',forService:'account.context',options:['account','programme']})
    const choice=await choose(q,'STUDENT',complete)
    expect(calls()).toBe(2)
    expect(choice.selections.size).toBe(0)
    const text=campusQualitativeClarification(choice.clauseDecisions[0]!.clarification!)
    expect(text).toContain('حسابك')
    expect(text).toContain('البرنامج')
  })

  test('supervisor: missing detail-shape dimension, count source vs agenda',async()=>{
    const q='شو عندي؟'
    const {complete}=unknownThen({dimension:'detail',options:['supervisor.students','today.tasks']})
    const choice=await choose(q,'SUPERVISOR',complete)
    expect(choice.selections.size).toBe(0)
    const text=campusQualitativeClarification(choice.clauseDecisions[0]!.clarification!)
    expect(text).toContain('طلابك المعيّنين')
    expect(text).toContain('أجندتك')
  })

  test('official field distinctions use real labels, not unrelated sources or unsupported factual claims',async()=>{
    const q='كم طلب من طلبات التسجيل؟'
    const {complete,calls}=unknownThen({dimension:'period',forService:'admin.transactions',options:['pendingAdmissions','submittedAdmissionsToday']})
    const result=await choose(q,'ADMIN',complete)
    expect(calls()).toBe(2)
    expect(result.selections.size).toBe(0)
    const text=campusQualitativeClarification(result.clauseDecisions[0]!.clarification!)
    expect(text).toContain('بانتظار المعالجة أو الرسم أو المراجعة')
    expect(text).toContain('اليوم بتوقيت غزة')
    expect(text).not.toContain('لا يوجد')
  })
  test('scope options are validated against the selected service of the current role',async()=>{
    const {complete}=unknownThen({dimension:'scope',forService:'account.context',options:['account','public']})
    const result=await choose('شو وضعي؟','GUEST',complete)
    expect(result.selections.size).toBe(0)
    expect(result.clauseDecisions[0]?.clarification).toBeUndefined()
  })

  test('fake clarify fields are rejected: no descriptor, no read, no third call',async()=>{
    const q='كم العدد عندكم؟'
    for(const clarify of [
      {dimension:'source',options:['admin.secret','support.status']},
      {dimension:'source',options:['admin.transactions','support.status'],note:'العدد ٥'},
      {dimension:'topic',options:['admin.transactions','support.status']},
      {dimension:'source',options:['admin.transactions']},
      {dimension:'source',options:['admin.transactions','admin.transactions']},
      {dimension:'source',options:['admin.transactions','support.status','today.tasks','account.context']},
      {dimension:'scope',forService:'account.context',options:['account','institution']},
      {dimension:'source',options:['exams.attempts','support.status']}, // not authorized for ADMIN
      {dimension:'scope',forService:'admin.transactions',options:['account','programme']},
      {dimension:'scope',options:['account','programme']},
      {dimension:'state',forService:'admin.transactions',options:['unpaidInvoices','inventedField']},
      {dimension:'state',forService:'supervisor.students',options:['assignedStudents','activeStudents']},
      {dimension:'period',forService:'support.status',options:['today.tasks','support.status']},
      'حدّد الموضوع',
    ]){
      const {complete,calls}=unknownThen(clarify)
      const choice=await choose(q,'ADMIN',complete)
      expect(calls()).toBe(2)
      expect(choice.selections.size).toBe(0)
      expect(choice.blocked.get(1)).toBe('clarify')
      expect(choice.clauseDecisions[0]?.clarification).toBeUndefined()
    }
  })

  test('clarify never rides a positive read, a negation, or an action',async()=>{
    const q='كم طلب التحاق بانتظار المعالجة؟'
    for(const first of [
      {index:1,text:q,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',
       field:'pendingAdmissions',clarify:{dimension:'source',options:['admin.transactions','support.status']}},
      {index:1,text:q,polarity:'negative',owner:'self',
       clarify:{dimension:'source',options:['admin.transactions','support.status']}},
    ]){
      let calls=0
      const choice=await choose(q,'ADMIN',async opts=>{
        calls++
        const raw=response([first]);opts.validate?.(raw);return raw
      }).catch(()=>undefined)
      // Provider validator rejects the shape; nothing is read either way.
      expect(choice?.selections.size??0).toBe(0)
      expect(choice?.clauseDecisions[0]?.clarification).toBeUndefined()
    }
  })
})
