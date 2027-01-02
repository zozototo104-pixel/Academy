import {expect,test} from 'bun:test'
import {campusPaymentLinksAllow,campusPaymentLinksWhere,campusStudentScopeAllows} from '../../src/lib/campus-record-scope'
import type {CampusBoundScope} from '../../src/lib/campus-read-binding'
const scope:CampusBoundScope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'p',admissionIds:['a1'],enrollmentIds:['e1','e-old']}
const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
test('bound payment predicates intersect both non-null links and preserve historical enrollment IDs',()=>{
  expect(campusPaymentLinksWhere(scope)).toEqual([
    {OR:[{admissionId:null},{admissionId:{in:['a1']}}]},
    {OR:[{enrollmentId:null},{enrollmentId:{in:['e1','e-old']}}]},
    {OR:[{admissionId:{in:['a1']}},{enrollmentId:{in:['e1','e-old']}}]},
  ])
  for(const [admissionId,enrollmentId,ok] of [
    ['a1',null,true],[null,'e1',true],['a1','e-old',true],
    ['a1','new',false],['new','e1',false],[null,null,false],['new',null,false],
  ] as const)expect(campusPaymentLinksAllow(scope,{admissionId,enrollmentId})).toBe(ok)
  expect(campusStudentScopeAllows(scope,actor,'p')).toBe(true)
  expect(campusStudentScopeAllows(scope,actor,'other')).toBe(false)
  expect(campusStudentScopeAllows(scope,{...actor,id:'other'},'p')).toBe(false)
  expect(campusStudentScopeAllows(scope,{...actor,emailVerifiedAt:null},'p')).toBe(false)
})
test('actual official finance and admission readers receive frozen IDs, fresh actor, and never return new/cross-linked rows',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  const scope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'p',admissionIds:['a1'],enrollmentIds:['e1','e-old']}
  let reads=0,allowed=true
  const row=(invoiceNo,admissionId,enrollmentId)=>({invoiceNo,admissionId,enrollmentId,purpose:'OTHER',status:'PAID',currency:'USD',amountCents:100,amount:1,admission:admissionId?{programId:'p'}:null,enrollment:enrollmentId?{programId:'p'}:null,proofs:[],waiverCodes:[],refundClaim:null})
  const rows=[row('valid','a1','e1'),row('historical',null,'e-old'),row('new-admission','a-new','e1'),row('cross-link','a1','e-new'),row('unlinked',null,null)]
  mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
  mock.module('@/lib/db',()=>({db:{
   admissionApplication:{
    findFirst:async({where})=>{assert.deepEqual(where.id.in,['a1']);assert.equal(where.userId,'owner');assert.equal(where.email,'owner@example.test');return allowed?{id:'a1'}:null},
    findMany:async({where})=>{assert.deepEqual(where.id.in,['a1']);assert.equal(where.userId,'owner');assert.equal(where.email,'owner@example.test');return allowed?[{id:'a1',programId:'p',program:'QA',status:'CERTIFIED',files:[],programRef:null}]:[]},
   },
   enrollment:{findFirst:async({where})=>{assert.deepEqual(where.id.in,['e1','e-old']);assert.equal(where.userId,'owner');return allowed?{id:'e-old'}:null}},
   payment:{findMany:async({where,select})=>{
    reads++
    assert.equal(select.enrollmentId,true)
    assert.ok(where.AND.some(x=>x.OR?.some(y=>y.admissionId?.in?.includes('a1'))))
    assert.ok(where.AND.some(x=>x.OR?.some(y=>y.enrollmentId?.in?.includes('e-old'))))
    // Deliberately return rows beyond the SQL predicate to exercise the
    // response-side defensive filter as well as inspecting the actual SQL.
    return where.status.in.includes('PAID')?rows:[]
   }},
  }}))
  mock.module('@/lib/tuition-installments',()=>({readActiveTuitionInstallmentAppeal:async()=>null}))
  const {readCampusFinanceFacts}=await import('./src/lib/campus-finance-facts')
  const {readCampusAdmissionFacts}=await import('./src/lib/campus-admission-facts')
  const finance=await readCampusFinanceFacts('p',scope)
  assert.equal(finance.status,'ok');assert.deepEqual(finance.invoices.map(x=>x.invoiceNo),['valid','historical'])
  assert.equal((await readCampusAdmissionFacts('p',scope)).applications.length,1)
  assert.equal((await readCampusFinanceFacts('p',{...scope,admissionIds:[],enrollmentIds:[]})).status,'not_accessible')
  assert.equal(reads,2)
  allowed=false
  assert.equal((await readCampusFinanceFacts('p',scope)).status,'not_accessible')
  assert.equal((await readCampusAdmissionFacts('p',scope)).status,'not_accessible')
  user={...user,id:'new-owner'}
  assert.equal((await readCampusFinanceFacts('p',scope)).status,'not_accessible')
  assert.equal(reads,2)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
