import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

type Role = 'STUDENT' | 'ADMIN' | 'SUPERVISOR'
const select = async (role: Role, question: string, service: string, extra: Record<string, unknown> = {}) =>
  selectCampusSharedUnderstanding([{ index: 1, operationText: question, desk: 'reception' }],role,
    async opts => {
      const raw = JSON.stringify({mode:'tools',decisions:[
        {index:1,text:question,polarity:'positive',owner:'self',scope:'account',service,...extra},
      ]})
      opts.validate?.(raw)
      return raw
    },undefined,undefined,{question})

async function planned(role: Role, question: string, service: string, extra: Record<string, unknown> = {}) {
  const chosen = await select(role,question,service,extra)
  const ctx: CampusContext={role,name:null,programs:role==='STUDENT'?[{id:'p',title:'فنون النسيج',state:'waiting',study:false,supervisor:null}]:[],cards:[]}
  const binding: CampusReadBinding={role,actorId:'synthetic',publicProgramIds:[],
    enrolled:[],admissions:role==='STUDENT'?[{admissionId:'a',programId:'p'}]:[]}
  const result=planCampusDialogueTools({desk:'reception',question},ctx,binding,Date.now()+5000,undefined,chosen)
  if(!result||result.overflow)throw Error('missing ordered plan')
  const scopes=result.clauses.flatMap(c=>c.operations.map(op=>result.registry.verified(op.scope)?.kind))
  const operations=[...result.invocations.values()].map(i=>i.tool.name)
  result.registry.dispose()
  return {scopes,operations,blocked:chosen.blocked.get(1)}
}

describe('request target and output shape, independent synthetic examples',()=>{
  test('institutional service state is not a personal schedule just because today is mentioned',async()=>{
    for(const q of ['كيف حال المكاتب اليوم؟','هل الخدمات متاحة الآن؟','ما وضع موظفي المقر هذا الأسبوع؟']){
      const r=await planned('STUDENT',q,'today.tasks')
      expect(r.operations,q).toEqual([])
      expect(r.blocked,q).toBe('clarify')
    }
  })
  test('an application or human cohort workflow asks its own next step, not account-wide reminders',async()=>{
    for(const q of [
      'أرسلت مستندات الالتحاق، ما الإجراء القادم؟',
      'ما هي الخطوة المقبلة عقب طلب القبول؟',
      'ما الخطوة المقبلة وأنا أنتظر بدء الفوج البشري؟',
    ]){
      const r=await planned('STUDENT',q,'today.tasks')
      expect(r.operations,q).toEqual([])
    }
  })
  test('account access instructions are a procedure despite a first-person problem',async()=>{
    for(const q of ['كيف أغير كلمة السر إذا فقدتها؟','ما كيفية استرجاع كلمة المرور الخاصة بحسابي؟',
      'كيف أرجع الدخول لحسابي وأنا ناسي الباسورد؟']){
      const r=await planned('STUDENT',q,'support.status',{qualifier:{kind:'aggregate',category:'all'}})
      expect(r.operations,q).toEqual([])
      expect(r.blocked,q).toBe('clarify')
    }
  })
  test('detail request with an intervening possessive or object cannot be handled by count',async()=>{
    for(const [role,q,service,field] of [
      ['ADMIN','أعرض تفاصيل أصحاب ملفات التسجيل','admin.transactions','pendingAdmissions'],
      ['ADMIN','بدي أسماء مقدمي طلبات التمديد','admin.transactions','pendingExtensionRequests'],
      ['SUPERVISOR','ورجيني نصوص مرفقات طلبات المراجعة','supervisor.students','pendingUnitGradeReviews'],
    ] as const){
      const r=await planned(role,q,service,{field})
      expect(r.operations,q).toEqual([])
      expect(r.blocked,q).toBe('clarify')
    }
  })
  test('legitimate agenda/count/ticket intent remains readable; veto never chooses a replacement',async()=>{
    for(const [role,q,service,extra] of [
      ['STUDENT','أي مهام لازم أتممها هسا؟','today.tasks',{}],
      ['ADMIN','ورجيني جدول مهامي اليوم','today.tasks',{}],
      ['ADMIN','قديش ملفات التقديم المعلقة؟','admin.transactions',{field:'pendingAdmissions',counterScope:{topic:'admission_application',state:'pending',period:null}}],
      ['SUPERVISOR','كم التماس إعادة فتح معلق؟','supervisor.students',{field:'pendingReopenAppeals',counterScope:{topic:'reopen_appeal',state:'pending',period:null}}],
      ['STUDENT','كم طلبات الدعم عندي؟','support.status',{qualifier:{kind:'aggregate',category:'requests'}}],
    ] as const){
      const r=await planned(role,q,service,extra)
      expect(r.operations,q).toEqual([service])
      expect(r.scopes,q).toEqual(['account'])
    }
  })
  test('the contract only vetoes; compound decisions preserve the independent lawful count',async()=>{
    const first='أعرض تفاصيل ملفات التمديد'
    const second='كم عدد الفواتير المتأخرة؟'
    const q=first+'، '+second
    const choice=await selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'administration'}],'ADMIN',async opts=>{
      const raw=JSON.stringify({mode:'tools',decisions:[
        {index:1,text:first,polarity:'positive',owner:'self',scope:'account',service:'admin.transactions',field:'pendingExtensionRequests'},
        {index:1,text:second,polarity:'positive',owner:'self',scope:'account',service:'admin.transactions',field:'unpaidInvoices',counterScope:{topic:'invoice',state:'unpaid',period:null}},
      ]})
      opts.validate?.(raw);return raw
    },undefined,undefined,{question:q})
    expect(choice.clauseDecisions.map(d=>[d.text,d.field??d.blocked])).toEqual([[first,'clarify'],[second,'unpaidInvoices']])
  })
})
