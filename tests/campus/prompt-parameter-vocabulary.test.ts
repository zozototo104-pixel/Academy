import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import type { CampusToolName } from '@/lib/campus-agent'

type Role = 'STUDENT' | 'VISITOR' | 'UNVERIFIED' | 'DISABLED' | 'GUEST'
const vocabulary = async (role: Role, question: string, service: CampusToolName, scope: 'account' | 'public' | 'programme', owner: 'self' | 'public', valid: object, malformed: object[], contract: (guide: any) => void) => {
  const make = (parameters: object, useScope = scope, useOwner = owner) => JSON.stringify({ mode: 'tools', decisions: [{ index: 1, text: question, polarity: 'positive', owner: useOwner, service, scope: useScope, parameters }] })
  const result = await selectCampusSharedUnderstanding([{ index: 1, operationText: question }], role, async opts => {
    const catalog = JSON.parse(opts.system.split('\n').find(line => line.startsWith('قائمة الخدمات: '))!.slice('قائمة الخدمات: '.length))
    const row = catalog.find(item => item.service === service)
    expect(row.scopes).toContain(scope)
    expect(opts.system).toContain('scope=public مع owner=public')
    expect(opts.system).toContain('required وoptional وrequiredForProgramme وصفٌ للمفاتيح')
    contract(row.parameters)
    for (const bad of malformed) expect(() => opts.validate?.(make(bad))).toThrow('invalid shared understanding: parameters')
    expect(() => opts.validate?.(make(valid, scope === 'public' ? 'account' : 'public'))).toThrow('invalid shared understanding: service_scope')
    expect(() => opts.validate?.(make(valid, scope, owner === 'self' ? 'public' : 'self'))).toThrow('invalid shared understanding: owner_scope')
    const raw = make(valid)
    opts.validate?.(raw)
    return raw
  }, Date.now() + 5000, undefined, { question })
  expect(result.selections.get(1)).toBe(service)
}

describe('actual model catalogue uses wire parameter vocabulary without relaxing the decoder', () => {
  for (const [role, scope, owner] of [['STUDENT','account','self'], ['VISITOR','account','self'], ['UNVERIFIED','public','public'], ['DISABLED','public','public']] as const) {
    test(`${role} library search has real topic key and role-specific scope`, () => vocabulary(role, 'اعرض كتب القيادة المنشورة', 'library.search', scope, owner,
      { kind:'book', programmeFilter:'none', topic:'القيادة' }, [{ kind:'book', programmeFilter:'none', optionalTopic:'القيادة' }, { kind:'book' }], guide => {
        expect(Object.keys(guide.required).sort()).toEqual(['kind','programmeFilter'])
        expect(Object.keys(guide.optional)).toEqual(['topic'])
        expect(JSON.stringify(guide)).not.toContain('optionalTopic')
      }))
  }
  test('library explain requires topic; no extra permissions', () => vocabulary('STUDENT', 'اشرح مفهوم القيادة من المكتبة', 'library.explain', 'account', 'self',
    {kind:'all',programmeFilter:'none',topic:'القيادة'}, [{kind:'all',programmeFilter:'none'}], guide => {
      expect(Object.keys(guide.required).sort()).toEqual(['kind','programmeFilter','topic'])
    }))
  test('public catalogue requires aspect and describes exact optional wire keys', () => vocabulary('GUEST', 'اعرض البرامج المنشورة في الدبلوم', 'programs.catalog', 'public', 'public',
    {aspect:'overview',categories:['DIPLOMA'],searchTitles:['القيادة']}, [{categories:['DIPLOMA']},{aspect:'overview',optionalCategories:['DIPLOMA']},{aspect:'overview',optionalSearchTitles:['القيادة']}], guide => {
      expect(Object.keys(guide.required)).toEqual(['aspect'])
      expect(Object.keys(guide.optional).sort()).toEqual(['categories','searchTitles'])
    }))
  test('finance invoices uses purpose and conditional programmeRef, not optionalPurpose', () => vocabulary('STUDENT','كم قيمة فاتورتي الدراسية؟','finance.invoices','account','self',
    {field:'invoice_overview',purpose:'tuition'}, [{field:'invoice_overview',optionalPurpose:'tuition'},{purpose:'tuition'},{field:'invoice_overview',programmeRef:'selected'}], guide => {
      expect(Object.keys(guide.required)).toEqual(['field'])
      expect(Object.keys(guide.optional)).toEqual(['purpose'])
      expect(guide.requiredForProgramme.programmeRef).toEqual(['selected','named','prior','only'])
    }))
  test('finance programme scope requires the actual programmeRef key', () => vocabulary('STUDENT','كم قيمة فاتورتي الدراسية في برنامجي الحالي؟','finance.invoices','programme','self',
    {field:'invoice_overview',purpose:'tuition',programmeRef:'selected'}, [{field:'invoice_overview'},{field:'invoice_overview',programmeRef:'none'}], guide => {
      expect(guide.requiredForProgramme.programmeRef).toContain('selected')
    }))
  test('library does not become available for GUEST', async () => {
    const question = 'اعرض كتب القيادة المنشورة'
    let advertisedServices: string[] | undefined
    let validatorResult: string | undefined
    const result = await selectCampusSharedUnderstanding([{index:1,operationText:question}],'GUEST',async opts=>{
      const catalog = JSON.parse(opts.system.split('\n').find(line => line.startsWith('قائمة الخدمات: '))!.slice('قائمة الخدمات: '.length))
      advertisedServices ??= catalog.map(item => item.service)
      const denied=JSON.stringify({mode:'tools',decisions:[{index:1,text:question,polarity:'positive',owner:'self',scope:'account',service:'library.search',parameters:{kind:'book',programmeFilter:'none'}}]})
      if (validatorResult === undefined && opts.validate) {
        try { opts.validate(denied); validatorResult = 'accepted' }
        catch (error) { validatorResult = error instanceof Error ? error.message : String(error) }
      }
      return JSON.stringify({mode:'tools',decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown'}]})
    },Date.now()+5000,undefined,{question})
    // The model callback catches errors internally, so assert captured evidence
    // here. An unwired callback or swallowed assertion cannot count as a denial.
    expect(advertisedServices).toBeDefined()
    expect(advertisedServices).not.toContain('library.search')
    expect(advertisedServices).not.toContain('library.explain')
    expect(validatorResult).toContain('invalid shared understanding: service_scope')
    expect(result.selections.size).toBe(0)
  })
})
