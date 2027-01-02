import { describe, expect, test } from 'bun:test'
import { campusProgramReferences, publicGrantProgramTargets } from '@/lib/campus-program-targets'
import {
  resolveCampusStudentProgrammeScope,
  resolveCampusPublicDiscoveryTarget,
  resolveCampusPublicOrOwnedProgrammeFilter,
} from '@/lib/campus-dialogue-programme-scope'
import { parseCampusActionRequest, resolveCampusActionScope } from '@/lib/campus-dialogue-actions'
import { planCampusOrderedRequest, type CampusOrderedSemanticOptions } from '@/lib/campus-ordered-request'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'

const programmes = [
  { id: 'a', title: 'تصميم المتاحف' },
  { id: 'b', title: 'صيانة الحدائق' },
  { id: 'c', title: 'علوم البحار' },
  { id: 'private', title: 'صيانة الحدائق' },
]
const binding: CampusReadBinding = {
  role: 'STUDENT', actorId: 'synthetic', publicProgramIds: ['a', 'b', 'c'],
  enrolled: [{ programId: 'a', enrollmentId: 'ea' }, { programId: 'private', enrollmentId: 'ep' }],
  admissions: [],
}
const prior = 'متى يبدأ برنامج تصميم المتاحف؟'
const resolve = (scope: 'account' | 'programme', ref: 'named' | 'prior' | 'selected' | 'only' | undefined,
  text: string, previous?: string, selected = 'a') =>
  resolveCampusStudentProgrammeScope(scope, ref, binding, programmes, text, previous, selected)

describe('explicit programme boundary; no model-selected widening', () => {
  test('same exact title at different grammatical positions; unknown extensions remain unresolved', () => {
    for (const wording of ['هل مدة الانتظار تنحسب في برنامج تصميم المتاحف؟',
      'هل انتظار برنامج تصميم المتاحف من مدة الدراسة؟', 'برنامج تصميم المتاحف هل يبدأ اليوم؟']) {
      expect(campusProgramReferences(wording, programmes)).toEqual([{ kind: 'resolved', targets: [programmes[0]] }])
    }
    expect(campusProgramReferences('برنامج تصميم المتاحف الرقمية', programmes)).toEqual([{ kind: 'unresolved' }])
    expect(resolve('programme', 'named', 'برنامج تصميم المتاحف الرقمية')).toEqual({ kind: 'clarify' })
    expect(resolve('programme', 'named', 'برنامج علوم البحار')).toEqual({ kind: 'denied' })
    expect(resolve('programme', 'named', 'برنامج صيانة الحدائق')).toEqual({ kind: 'clarify' })
  })

  test('omitted programme reference cannot silently widen follow-up to account', () => {
    for (const wording of ['وشو وضع باقي الأقساط بعد الخصم؟', 'هل تم تسجيل الدفعة عنه؟', 'أعرض كشف الرسوم',
      'متى موعد إنهائها؟']) {
      expect(resolve('account', undefined, wording, prior)).toEqual({ kind: 'clarify' })
    }
    expect(resolve('programme', 'prior', 'هل تم تسديد الدفعة؟', prior)).toEqual({ kind: 'programme', programId: 'a' })
    expect(resolve('programme', 'selected', 'كم المبلغ؟', prior, 'private')).toEqual({ kind: 'clarify' })
    expect(resolve('account', undefined, 'كم فاتورة كل برامجي؟', prior)).toEqual({ kind: 'account' })
    expect(resolve('account', undefined, 'مش كل برامجي', prior)).toEqual({ kind: 'clarify' })
    expect(resolve('account', undefined, 'كم رسوم هذا البرنامج؟')).toEqual({ kind: 'clarify' })
    expect(resolve('account', undefined, 'كم فواتيري؟', 'مرحبا')).toEqual({ kind: 'account' })
  })

  test('official payment action checks reference even when model chooses an account doorway', () => {
    const action = parseCampusActionRequest('STUDENT', 'account', { kind: 'open_payments' })!
    expect(resolveCampusActionScope(action, binding, programmes, 'افتح المالية لبرنامج تصميم المتاحف', undefined, 'a')).toEqual({ kind: 'clarify' })
    expect(resolveCampusActionScope(action, binding, programmes, 'افتح صفحة الدفع', prior, 'a')).toEqual({ kind: 'clarify' })
    expect(resolveCampusActionScope(action, binding, programmes, 'افتح المالية لكل برامجي', prior, 'a')).toEqual({ kind: 'account' })
  })

  test('public apply may not discard an explicit or ambiguous target', () => {
    for (const ref of [undefined, 'none']) {
      const action = parseCampusActionRequest('STUDENT', 'public', { kind: 'apply_program', ...(ref ? { programmeRef: ref } : {}) })!
      expect(resolveCampusActionScope(action, binding, programmes, 'افتح طلب التحاق برنامج علوم البحار', undefined, 'a')).toEqual({ kind: 'clarify' })
      expect(resolveCampusActionScope(action, binding, programmes, 'افتح طلب التحاق برنامج غير موجود', undefined, 'a')).toEqual({ kind: 'clarify' })
      expect(resolveCampusActionScope(action, binding, programmes, 'افتح طلب التحاق', undefined, 'a')).toEqual({ kind: 'public' })
    }
    const named = parseCampusActionRequest('STUDENT', 'public', { kind: 'apply_program', programmeRef: 'named' })!
    expect(resolveCampusActionScope(named, binding, programmes, 'افتح طلب التحاق برنامج علوم البحار', undefined, 'a')).toEqual({ kind: 'public', programId: 'c' })
    expect(resolveCampusActionScope(named, binding, programmes, 'افتح طلب التحاق برنامج صيانة الحدائق', undefined, 'a')).toEqual({ kind: 'clarify' })
  })

  test('unfiltered library cannot discard explicit unknown reference or inherited target', () => {
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'كتب برنامج مجهول', undefined, 'a')).toEqual({ kind: 'clarify' })
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'شو الكتب فيه؟', prior, 'a')).toEqual({ kind: 'clarify' })
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'ابحث عن كتب التاريخ', undefined, 'a')).toEqual({ kind: 'none' })
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'ابحث عن شرح برنامج التحليل المالي', undefined, 'a','التحليل المالي')).toEqual({kind:'none'})
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'كتب برنامج مجهول', undefined, 'a','مجهول')).toEqual({kind:'clarify'})
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'ابحث عن شرح برنامج تصميم المتاحف', undefined, 'a','تصميم المتاحف')).toEqual({kind:'clarify'})
    expect(resolveCampusPublicOrOwnedProgrammeFilter('none', binding, programmes, 'ابحث عن شرح برنامج التحليل المالي', undefined, 'a','عنوان غير مذكور')).toEqual({kind:'clarify'})
  })
})

describe('only public references can narrow public discovery', () => {
  const discover = (text: string, titles?: string[], previous?: string, selected = 'a') =>
    resolveCampusPublicDiscoveryTarget(binding.publicProgramIds, programmes, text, previous, selected, titles)
  test('generic catalogue and grants ignore UI-selected programme; unknown and foreign targets clarify', () => {
    expect(discover('ما البرامج المتاحة عندكم؟', undefined, undefined, 'private')).toEqual({ kind: 'none' })
    expect(discover('ما المنح العامة المتاحة؟')).toEqual({ kind: 'none' })
    expect(discover('ما رسوم برنامج علوم البحار؟')).toEqual({ kind: 'programme', programId: 'c' })
    expect(discover('ما رسوم برنامج مجهول؟')).toEqual({ kind: 'clarify' })
    expect(discover('ما رسوم برنامج صيانة الحدائق؟')).toEqual({ kind: 'clarify' })
  })
  test('search titles must be grounded, full exact names cannot be substituted', () => {
    expect(discover('كم رسوم تصميم المتاحف؟', ['علوم البحار'])).toEqual({ kind: 'clarify' })
    expect(discover('قارن تصميم المتاحف وعلوم البحار', ['تصميم المتاحف', 'علوم البحار'])).toEqual({ kind: 'none' })
    expect(discover('قارن تصميم المتاحف وعلوم البحار', ['تصميم المتاحف'])).toEqual({ kind: 'clarify' })
    expect(discover('ما رسوم علوم البحار؟', ['علوم البحار'])).toEqual({ kind: 'programme', programId: 'c' })
    expect(discover('كم الرسوم؟', undefined, prior)).toEqual({ kind: 'programme', programId: 'a' })
    expect(discover('كم رسوم هذا البرنامج؟', undefined, prior, 'c')).toEqual({ kind: 'clarify' })
  })

  test('public grant helper does not turn a private selector into a public filter', () => {
    const context: CampusContext = {
      role:'STUDENT',name:null,programs:[],
      cards:programmes.slice(0,3).map(p=>({desk:'admissions-officer',title:p.title,programId:p.id,
        href:'/apply?program='+p.id,label:'فتح طلب الالتحاق',detail:''})),
    }
    expect(publicGrantProgramTargets('شو المنح المتاحة؟',context,'a')).toEqual({targets:[],unresolved:false})
    expect(publicGrantProgramTargets('هل عندكم تخفيض لبرنامج تصميم المتاحف الرقمية؟',context,'a')).toEqual({targets:[],unresolved:true})
    expect(publicGrantProgramTargets('شو منحة برنامج علوم البحار؟',context,'a')).toEqual({targets:[programmes[2]],unresolved:false})
    expect(publicGrantProgramTargets('منح هذا البرنامج',context,'a')).toEqual({targets:[programmes[0]],unresolved:false})
  })

  test('actual ordered registry binds public catalogue and grants independently of private selector', () => {
    const ctx: CampusContext = {
      role: 'STUDENT', name: null,
      programs: programmes.filter(p => p.id === 'private' || p.id === 'a').map(p => ({ ...p, state: 'active', study: true, supervisor: null })),
      cards: programmes.filter(p => binding.publicProgramIds.includes(p.id)).map(p => ({
        desk: 'admissions-officer', title: p.title, programId: p.id, href: '/apply?program=' + p.id, label: 'فتح طلب الالتحاق', detail: '',
      })),
    }
    function bound(question: string, tool: 'programs.catalog' | 'scholarships.offers', titles?: string[]) {
      const semantic: CampusOrderedSemanticOptions = {
        indexSelectionLists: new Map([[1, [tool]]]),
        aiIndexSelections: new Set([1]),
        indexToolScopes: new Map([['1:' + tool, 'public']]),
        ...(tool === 'programs.catalog' ? { indexToolCatalogParameters: new Map([['1:' + tool,
          { service: 'programs.catalog', aspect: 'overview', ...(titles ? { searchTitles: titles } : {}) }]]) } : {}),
        verifiedSegments: [{ index: 0, start: 0, end: question.length, state: 'resolved', evidence: [] }],
      }
      const plan = planCampusOrderedRequest({ desk: 'admissions-officer', question, programId: 'private' }, ctx, binding, Date.now() + 10000, undefined, semantic)
      if (!plan || plan.overflow) throw Error('missing plan')
      const scopes = [...plan.invocations.values()].map(v => plan.registry.verified(v.operation.scope))
      const result = { states: plan.clauses.map(c => c.state), scopes: scopes.map(s => [s?.kind, s?.programId]), privateIds: scopes.flatMap(s => s?.enrollmentIds ?? []) }
      plan.registry.dispose()
      return result
    }
    expect(bound('ما البرامج المتاحة عندكم؟', 'programs.catalog')).toEqual({ states: ['resolved'], scopes: [['public', undefined]], privateIds: [] })
    expect(bound('ما المنح العامة المتاحة؟', 'scholarships.offers')).toEqual({ states: ['resolved'], scopes: [['public', undefined]], privateIds: [] })
    expect(bound('ما رسوم علوم البحار؟', 'programs.catalog', ['علوم البحار'])).toEqual({ states: ['resolved'], scopes: [['public', 'c']], privateIds: [] })
    expect(bound('ما رسوم علوم البحار؟', 'programs.catalog', ['تصميم المتاحف'])).toEqual({ states: ['clarify'], scopes: [], privateIds: [] })
  })
})
