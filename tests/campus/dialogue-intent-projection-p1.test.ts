import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding, type CampusSharedContext } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

const select = async (role: string, question: string, decision: Record<string, unknown>,
  context?: CampusSharedContext, inspect?: (system: string, payload: any) => void) =>
  selectCampusSharedUnderstanding([{ index: 1, operationText: question, desk: 'reception' }], role,
    async opts => {
      inspect?.(opts.system, JSON.parse(opts.history[0].text))
      const output = JSON.stringify({ mode: 'tools', decisions: [
        { index: 1, text: question, polarity: 'positive', owner: 'self', scope: 'account', ...decision },
      ] })
      opts.validate?.(output)
      return output
    }, undefined, undefined, { question, ...context })

describe('closed role and semantic projection contract', () => {
  test('public director procedure available to every role; private case is not a guest or admin source', async () => {
    for (const role of ['GUEST','VISITOR','UNVERIFIED','DISABLED','ADMIN','SUPERVISOR','STUDENT']) {
      const q = 'كيف الواحد يطلب مقابلة مدير الأكاديمية عند وجود موضوع معقد؟'
      const choice = await select(role, q, { service: 'director.case', qualifier: { kind: 'procedure' }, scope: 'public', owner: 'public' })
      expect(choice.clauseDecisions[0]?.qualifier).toEqual({ service: 'director.case', kind: 'procedure' })
      const ctx: CampusContext = { role: role as CampusContext['role'], name: null, programs: [], cards: [] }
      const binding: CampusReadBinding = { role, actorId: role === 'GUEST' ? null : 'synthetic',
        enrolled: [], admissions: [], publicProgramIds: [] }
      const plan = planCampusDialogueTools({ desk: 'reception', question: q }, ctx, binding, Date.now() + 5000, undefined, choice)
      if (!plan || plan.overflow) throw Error('no plan')
      expect(plan.clauses[0].state).toBe('resolved')
      const scope = plan.registry.verified(plan.clauses[0].operations[0].scope)!
      expect(scope.kind).toBe('public')
      expect(scope.enrollmentIds).toEqual([])
      expect(scope.admissionIds).toEqual([])
      plan.registry.dispose()
    }
    for (const role of ['GUEST','UNVERIFIED','DISABLED','ADMIN']) {
      const bad = await select(role, 'ما حالة ملفي عند المدير؟', { service: 'director.case', qualifier: { kind: 'case' } })
      expect(bad.clauseDecisions.some(c => c.service)).toBe(false)
    }
    expect((await select('VISITOR','موعد ملفي في برنامج محدد؟',
      { service: 'director.case', qualifier: { kind: 'booking' }, scope: 'programme' })).selections.size).toBe(0)
  })

  test('agenda is not a work statistic, account identity, or waiting duration', async () => {
    for (const [role, question] of [
      ['ADMIN','كم طلب قبول معلق بالمكتب؟'],
      ['SUPERVISOR','عدد الالتماسات اللي بانتظار المراجعة؟'],
      ['STUDENT','شو وضعي؟'],
      ['STUDENT','هل انتظار إطلاق الدفعة محسوب من مدة الدراسة؟'],
      ['STUDENT','شو اختصاصك؟'],
      ['ADMIN','شو مسؤولياتك؟'],
    ]) {
      const r = await select(role, question, { service: 'today.tasks' })
      expect(r.selections.size, question).toBe(0)
      expect(r.blocked.get(1), question).toBe('clarify')
    }
    for (const role of ['ADMIN','SUPERVISOR']) {
      expect((await select(role,'رتب لي مواعيد واجبات اليوم', { service:'today.tasks',scope:'programme' })).selections.size).toBe(0)
    }
    expect((await select('STUDENT','شو لازم أخلص اليوم؟',{ service:'today.tasks' })).selections.get(1)).toBe('today.tasks')
    expect((await select('SUPERVISOR','شو مواعيد شغلي اليوم؟',{ service:'today.tasks' })).selections.get(1)).toBe('today.tasks')
    expect((await select('SUPERVISOR','كم تكليف شخصي علي اليوم؟',{service:'today.tasks'})).selections.get(1)).toBe('today.tasks')
    expect((await select('ADMIN','كم طلب قبول علي اليوم؟',{service:'today.tasks'})).blocked.get(1)).toBe('clarify')
  })

  test('unsupported date and details are not silently answered by count readers', async () => {
    for (const [role, question, service, field] of [
      ['ADMIN','كم طلب التحاق قدم أمس؟','admin.transactions','submittedAdmissionsToday'],
      ['ADMIN','أعطيني تفاصيل طلبات القبول','admin.transactions','pendingAdmissions'],
      ['SUPERVISOR','كم واجب وصل بتاريخ 12/12؟','supervisor.students','pendingAssignments'],
      ['SUPERVISOR','ورجيني أسماء الطلاب','supervisor.students','currentStudents'],
    ]) {
      const r = await select(role, question, { service, field })
      expect(r.selections.size, question).toBe(0)
      expect(r.blocked.get(1), question).toBe('clarify')
    }
    expect((await select('ADMIN','كم طلب التحق اليوم؟',{ service:'admin.transactions',field:'submittedAdmissionsToday',counterScope:{topic:'admission_application',state:null,period:'today'} })).selections.get(1)).toBe('admin.transactions')
    expect((await select('ADMIN','شو طابور مراجعة طلبات القبول حالياً؟',{ service:'admin.transactions',field:'admissionQueue' })).selections.get(1)).toBe('admin.transactions')
    expect((await select('SUPERVISOR','كم واجب بانتظار التصحيح؟',{ service:'supervisor.students',field:'pendingAssignments',counterScope:{topic:'assignment',state:'pending',period:null} })).selections.get(1)).toBe('supervisor.students')
    const finished=await select('SUPERVISOR','كم بحث تخرج اعتمدت نتيجته؟',{service:'supervisor.students',field:'approvedTheses',counterScope:{topic:'thesis_submission',state:'result_approved',period:null}})
    expect(finished.selections.get(1)).toBe('supervisor.students');expect(finished.fields.get(1)).toBe('approvedTheses')
  })

  test('support procedural, specific and aggregate requests retain purpose, date and category', async () => {
    const aggregate = { service:'support.status',qualifier:{kind:'aggregate',category:'all'} }
    const specific = (day?: string) => ({ service:'support.status',qualifier:{kind:'specific',reference:{source:'unspecified'},...(day?{day}:{})} })
    for (const [question, decision] of [
      ['كيف أقدم طلب دعم؟', aggregate],
      ['شو صار بتذكرتي؟', aggregate],
      ['كم عدد تذاكر الدعم أمس؟', aggregate],
      ['كم عدد طلبات الدعم؟', specific()],
      ['شو صار بتذكرتي امبارح؟', specific('today')],
    ] as const) {
      const r = await select('STUDENT', question, decision)
      expect(r.selections.size, question).toBe(0)
      expect(r.blocked.get(1), question).toBe('clarify')
    }
    const prior = 'تذكرة c' + 'v'.repeat(24)
    expect((await select('STUDENT','شو صار فيها؟',aggregate,{previous:prior})).blocked.get(1)).toBe('clarify')
    expect((await select('STUDENT','شو صار بتذكرتي أمس؟',specific('yesterday'))).selections.get(1)).toBe('support.status')
    const count = await select('STUDENT','كم عدد طلبات الدعم؟',{service:'support.status',qualifier:{kind:'aggregate',category:'requests'}})
    expect(count.selections.get(1)).toBe('support.status')
  })

  test('ambiguous history removed as a reference hint; current question remains unmodified', async () => {
    const q = 'وين تبدأ عملية التسجيل من الصفر؟'
    const r = await select('VISITOR', q, {service:'admissions.application_help',scope:'public',owner:'public'}, {
      previous:'مرجع قديم متعارض', recentQuestions:['مرجع آخر'], neutralDialogue:[{question:'سؤال سابق',answer:'إجابة غير مثبتة'}],
      referenceContextAmbiguous:true,
    }, (system, payload) => {
      expect(payload.question).toBe(q)
      expect(payload.askerRole).toBe('VISITOR')
      expect(payload.referenceContextAmbiguous).toBe(true)
      expect(payload.previous).toBeUndefined()
      expect(payload.recentQuestions).toBeUndefined()
      expect(payload.neutralDialogue).toBeUndefined()
      expect(system).toContain('intentContract')
      expect(system).toContain('وصف وظيفة الموظف')
      expect(system).toContain('إجراءات بدء الالتحاق العامة')
    })
    expect(r.selections.get(1)).toBe('admissions.application_help')
  })

  test('semantic veto is clause-local, independent validated personal read survives', async () => {
    const bad = 'شو اختصاصك؟'
    const good = 'كم فاتورتي الحالية؟'
    const q = bad + ' ' + good
    const r = await selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'reception'}],'STUDENT',async opts => {
      const raw = JSON.stringify({mode:'tools',decisions:[
        {index:1,text:bad,polarity:'positive',owner:'self',scope:'account',service:'today.tasks'},
        {index:1,text:good,polarity:'positive',owner:'self',scope:'programme',service:'finance.invoices',parameters:{field:'current_invoice',programmeRef:'only'}},
      ]})
      opts.validate?.(raw); return raw
    },undefined,undefined,{question:q})
    expect(r.clauseDecisions.map(c => [c.text,c.service??c.blocked])).toEqual([[bad,'clarify'],[good,'finance.invoices']])
  })
})
