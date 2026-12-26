import {describe,expect,test} from 'bun:test'
import {
  campusAdminCounterScopes, campusCounterScopeGuard,
  campusSupervisorCounterScopes, parseCampusRequestedCounterScope,
} from '@/lib/campus-counter-scope'
import {adminCountLabels} from '@/lib/campus-admin-fields'
import {supervisorCountLabels} from '@/lib/campus-supervisor-fields'
import {selectCampusSharedUnderstanding,type CampusSharedComplete} from '@/lib/campus-shared-understanding'

const req=(topic:string|null,state:string|null,period:string|null)=>({topic,state,period})
const admin=(field:string,r:ReturnType<typeof req>)=>campusCounterScopeGuard('admin.transactions',field,r)

describe('counter scope map is complete over official fields',()=>{
  test('every admin and supervisor counter has a fixed scope',()=>{
    expect(Object.keys(campusAdminCounterScopes).sort()).toEqual(Object.keys(adminCountLabels).sort())
    expect(Object.keys(campusSupervisorCounterScopes).sort()).toEqual(Object.keys(supervisorCountLabels).sort())
  })
})

describe('counter scope guard decisions',()=>{
  test('generic requests clarify instead of assuming pending',()=>{
    const v=admin('pendingAdmissions',req(null,null,null))
    expect(v.ok).toBe(false)
    if(!v.ok){expect(v.options).toContain('pendingAdmissions');expect(v.options.length).toBeGreaterThan(1)}
  })
  test('fully specified counter passes; unrestricted period assumes nothing',()=>{
    expect(admin('pendingAdmissions',req('admission_application','pending',null))).toEqual({ok:true})
    expect(admin('submittedAdmissionsToday',req('admission_application',null,'today'))).toEqual({ok:true})
  })
  test('contradictory dimensions clarify, never drop one',()=>{
    // pending + today: no counter joins both; pendingAdmissions is all-time.
    expect(admin('pendingAdmissions',req('admission_application','pending','today')).ok).toBe(false)
    // today counter asked for the current queue state.
    expect(admin('submittedAdmissionsToday',req('admission_application','pending','today')).ok).toBe(false)
    // wrong topic entirely.
    expect(admin('pendingAdmissions',req('invoice','pending',null)).ok).toBe(false)
  })
  test('explicit total cannot be answered by a subset counter',()=>{
    expect(admin('pendingAdmissions',req('admission_application','any',null)).ok).toBe(false)
    expect(admin('submittedAdmissionsToday',req('admission_application',null,'all')).ok).toBe(false)
  })
  test('explicit unsupported aggregate or intersection is not an ambiguous request',()=>{
    const total=admin('activeStudents',req('student_account','any',null))
    expect(total).toMatchObject({ok:false,scopeUnavailable:true})
    const intersection=admin('pendingAdmissions',req('admission_application','pending','today'))
    expect(intersection).toMatchObject({ok:false,scopeUnavailable:true})
    const supportedElsewhere=admin('pendingAdmissions',req('admission_application',null,'today'))
    expect(supportedElsewhere.ok).toBe(false)
    expect('scopeUnavailable' in supportedElsewhere).toBe(false)
    const generic=admin('pendingAdmissions',req(null,null,null))
    expect('scopeUnavailable' in generic).toBe(false)
  })
  test('mixed: one dimension specified, sibling dimension assumed',()=>{
    // state semantic specified, topic not: still assumed.
    expect(admin('pendingAdmissions',req(null,'pending',null)).ok).toBe(false)
    // topic specified, state not, siblings differ: assumed.
    expect(admin('pendingAdmissions',req('admission_application',null,null)).ok).toBe(false)
    // topic+period specified, restrictive state assumed: clarify.
    expect(admin('admissionsReviewReadyAfterFeeToday',req('admission_application',null,'today')).ok).toBe(false)
  })
  test('unique counter for its topic may answer unspecified',()=>{
    expect(admin('openCampusTickets',req('campus_ticket',null,null)).ok).toBe(false) // today siblings exist
    expect(campusCounterScopeGuard('supervisor.students','assignedTheses',req('thesis_submission',null,null))).toEqual({ok:true})
  })
  test('work-queue group: labeled set, contradiction still clarifies',()=>{
    expect(admin('admissionQueue',req(null,null,null))).toEqual({ok:true})
    expect(admin('admissionQueue',req('admission_application',null,'all'))).toEqual({ok:true})
    expect(admin('admissionQueue',req('admission_application','any',null)).ok).toBe(false)
    expect(admin('financeQueue',req(null,'pending',null)).ok).toBe(false)
    expect(admin('appealReceivedToday',req(null,null,'today'))).toEqual({ok:true})
  })
  test('supervisor counters use the same guard',()=>{
    const sup=(f:string,r:ReturnType<typeof req>)=>campusCounterScopeGuard('supervisor.students',f,r)
    expect(sup('pendingAssignments',req(null,null,null)).ok).toBe(false)
    expect(sup('pendingAssignments',req('assignment','pending',null))).toEqual({ok:true})
    expect(sup('submittedTheses',req('thesis_submission','any',null)).ok).toBe(false)
  })
  test('null is never a value; malformed reports are invalid',()=>{
    expect(parseCampusRequestedCounterScope(undefined,'admin.transactions')).toBeUndefined()
    expect(parseCampusRequestedCounterScope({topic:null,state:'pending'},'admin.transactions'))
      .toEqual({topic:null,state:'pending',period:null})
    expect(parseCampusRequestedCounterScope({state:'invented'},'admin.transactions')).toBe('invalid')
    expect(parseCampusRequestedCounterScope({topic:'admission_application',extra:1},'admin.transactions')).toBe('invalid')
    expect(parseCampusRequestedCounterScope('pending','admin.transactions')).toBe('invalid')
  })
})

describe('guard enforced before reading in shared understanding',()=>{
  const response=(decisions:unknown[])=>JSON.stringify({mode:'tools',decisions})
  async function choose(q:string,decision:Record<string,unknown>,hint?:unknown){
    const complete:CampusSharedComplete=async opts=>{
      const raw=response([{index:1,text:q,polarity:'positive',owner:'self',
        service:'admin.transactions',scope:'account',...decision}])
      opts.validate?.(raw);return raw
    }
    return selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'admissions'}],
      'ADMIN',complete,Date.now()+10000,undefined,{question:q,clarificationHint:hint})
  }
  test('generic ask with assumed pending field clarifies with official options',async()=>{
    const r=await choose('قديش عدد الطلبات عندنا؟',{field:'pendingAdmissions'})
    expect(r.selections.size).toBe(0)
    expect(r.blocked.get(1)).toBe('clarify')
    expect(r.clauseDecisions[0]?.clarification?.options).toContain('pendingAdmissions')
  })
  test('specified pending admissions reads',async()=>{
    const r=await choose('كم طلب التحاق معلق؟',{field:'pendingAdmissions',
      counterScope:{topic:'admission_application',state:'pending',period:null}})
    expect(r.selections.get(1)).toBe('admin.transactions')
    expect(r.fields.get(1)).toBe('pendingAdmissions')
  })
  test('contradictory pending-today clarifies',async()=>{
    const r=await choose('كم طلب التحاق معلق من اليوم؟',{field:'pendingAdmissions',
      counterScope:{topic:'admission_application',state:'pending',period:'today'}})
    expect(r.selections.size).toBe(0)
    expect(r.blocked.get(1)).toBe('clarify')
  })
  test('topic ambiguity never generates unrelated options and the field labels bind the choice',async()=>{
    const r=await choose('قديش عدد الطلبات عندنا؟',{field:'pendingAdmissions',counterScope:req(null,null,null)})
    const descriptor=r.clauseDecisions[0]?.clarification
    if(!descriptor)throw Error('expected a typed counter clarification')
    expect(descriptor.dimension).toBe('counter')
    expect(descriptor.options.length).toBeGreaterThan(1)
    expect(descriptor.options.every(field=>campusAdminCounterScopes[field as keyof typeof campusAdminCounterScopes].topic==='admission_application')).toBe(true)
    const selected=descriptor.options[0]
    const next=await choose('الأول',{field:selected},descriptor)
    expect(next.fields.get(1) as string | undefined).toBe(selected)
    // A genuine new contradiction is never erased by the offered field.
    const wrong=await choose('الأول',{field:selected,counterScope:req('invoice',null,null)},descriptor)
    expect(wrong.selections.size).toBe(0)
  })
  test('missing scope gets exactly one existing bounded repair instead of a premature no-read',async()=>{
    const q='قديش إثبات دفع لسه بستنى تدقيق؟'
    let calls=0
    const result=await selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'finance'}],
      'ADMIN',async opts=>{
        calls++
        if(calls===2){
          const {clauses}=JSON.parse(opts.history[0].text)
          expect(clauses[0].missingCounterScope).toBe(true)
          expect(clauses[0].text).toBe(q)
        }
        const raw=response([{index:1,text:q,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',
          field:'pendingPaymentProofs',...(calls===2?{counterScope:req('payment_proof','pending',null)}:{})}])
        opts.validate?.(raw);return raw
      },Date.now()+10000,undefined,{question:q})
    expect(calls).toBe(2)
    expect(result.fields.get(1)).toBe('pendingPaymentProofs')
  })
  test('explicit unknown scope does not start a third call or masquerade as a number',async()=>{
    const q='قديش عدد الطلبات؟'
    let calls=0
    const result=await selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'admissions'}],
      'ADMIN',async opts=>{
        calls++
        const raw=response([{index:1,text:q,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',
          field:'pendingAdmissions',counterScope:req(null,null,null)}])
        opts.validate?.(raw);return raw
      },Date.now()+10000,undefined,{question:q})
    expect(calls).toBe(1)
    expect(result.selections.size).toBe(0)
    expect(result.blocked.get(1)).toBe('clarify')
  })
  test('same topic does not resolve a choice between several official projections',async()=>{
    const hint={dimension:'counter',forService:'admin.transactions',
      options:['pendingAdmissions','submittedAdmissionsToday','resubmittedDocumentsToday']}
    const ambiguous=await choose('طلبات الالتحاق',{field:'resubmittedDocumentsToday',
      counterScope:req('admission_application',null,null)},hint)
    expect(ambiguous.selections.size).toBe(0)
    expect(ambiguous.blocked.get(1)).toBe('clarify')
    const resolved=await choose('اللي أعادوا المرفقات',{field:'resubmittedDocumentsToday',
      counterScope:req(null,'documents_resubmitted',null)},hint)
    expect(resolved.fields.get(1)).toBe('resubmittedDocumentsToday')
  })
  test('valid clarification hint resolves its dimension',async()=>{
    const hint={dimension:'state',forService:'admin.transactions',
      options:['pendingAdmissions','submittedAdmissionsToday']}
    const r=await choose('المعلقة',{field:'pendingAdmissions',
      counterScope:{topic:null,state:'pending',period:null}},hint)
    expect(r.selections.get(1)).toBe('admin.transactions')
  })
})
