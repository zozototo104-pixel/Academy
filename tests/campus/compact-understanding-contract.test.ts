import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { campusAdminFields, campusAdminGroups } from '@/lib/campus-admin-fields'

const question = 'كيف أسترجع الدخول؟'
const choose = (role:string, output:unknown) =>
  selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],role,
    async opts=>{
      const raw=JSON.stringify(output)
      opts.validate?.(raw)
      return raw
    },Date.now()+5000,undefined,{question})
describe('compact understanding contract and exact safe normalization',()=>{
  test('closed sole clause can omit redundant mode, index and unique scope, never authority',async()=>{
    const result=await choose('ADMIN',{decisions:[{text:question,polarity:'positive',owner:'public',service:'support.access_help'}]})
    expect(result.selections.get(1)).toBe('support.access_help')
    expect(result.clauseDecisions[0].scope).toBe('public')
    for(const output of [
      {decisions:[{text:question,owner:'public',service:'support.access_help'}]},
      {decisions:[{text:question,polarity:'positive',service:'support.access_help'}]},
      {decisions:[{text:question,polarity:'positive',owner:'self',service:'support.access_help'}]},
      {decisions:[{text:'سؤال مختلف',polarity:'positive',owner:'public',service:'support.access_help'}]},
      {decisions:[{text:question,polarity:'positive',owner:'self',service:'admin.transactions'}]},
      {decisions:[{text:question,polarity:'positive',owner:'self',service:'support.access_help',scope:'account'}]},
    ]){
      const result=await choose('ADMIN',output)
      expect(result.selections.size).toBe(0)
      expect(result.clauseDecisions).toHaveLength(0)
    }
    const multipleScopes=await choose('STUDENT',{decisions:[{text:question,polarity:'positive',owner:'self',service:'today.tasks'}]})
    expect(multipleScopes.selections.size).toBe(0)
  })
  test('shared contract describes requested speech act separately from record lifecycle and role authority', async()=>{
    for (const role of ['ADMIN','SUPERVISOR','STUDENT']) {
      const result=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],role,
        async opts=>{
          expect(opts.system).toContain('polarity تصف قصد طلب القراءة أو الفعل، لا حالة السجل')
          expect(opts.system).toContain('owner=self يعني نطاق الخدمة المأذون لحساب السائل')
          expect(opts.system).toContain('للمشرف نطاق طلابه المعيّنين فقط')
          return JSON.stringify({mode:'tools',decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown'}]})
        },Date.now()+5000,undefined,{question})
      expect(result.selections.size).toBe(0)
    }
  })
  test('compact role-specific catalogue keeps every admin field and group, and logs only closed reason codes',async()=>{
    const before:Record<string,number>={GUEST:11269,STUDENT:21648,ADMIN:18945,SUPERVISOR:15043}
    for(const role of Object.keys(before)) {
      await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],role,
        async opts=>{
          expect(opts.system.length).toBeLessThan(before[role]*0.75)
          if(role==='ADMIN'){
            const raw=opts.system.split('\n').find(line=>line.startsWith('قائمة الخدمات: '))!
            const catalog=JSON.parse(raw.slice('قائمة الخدمات: '.length))
            const admin=catalog.find((row:{service:string})=>row.service==='admin.transactions')
            expect(Object.keys(admin.fields).sort()).toEqual([...campusAdminFields,...Object.keys(campusAdminGroups)].sort())
            expect(catalog.some((row:{service:string})=>row.service==='supervisor.students')).toBe(false)
            const bad=JSON.stringify({decisions:[{index:1,text:question,polarity:'positive',owner:'self',scope:'account',service:'admin.transactions',field:'PRIVATE_UNKNOWN_FIELD'}]})
            expect(()=>opts.validate?.(bad)).toThrow('invalid shared understanding: field')
            for(const [decisions,reason] of [
              [[], 'empty_decisions'],
              [[null], 'non_object_decision'],
              [[{index:1,text:question,polarity:'unknown',owner:'unknown',forged:'opaque'}], 'unexpected_decision_keys'],
            ] as const) {
              expect(()=>opts.validate?.(JSON.stringify({mode:'tools',decisions}))).toThrow('invalid shared understanding: '+reason)
            }
          }
          return JSON.stringify({mode:'tools',decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown'}]})
        },Date.now()+5000,undefined,{question})
    }
  })
})
