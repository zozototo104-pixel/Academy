import {expect,test} from 'bun:test'
import {parseCampusFinanceParameters as parse,resolveCampusFinanceScope as scope,campusFinanceParameterFocus as focus} from '@/lib/campus-dialogue-finance-parameters'
import type {CampusReadBinding} from '@/lib/campus-read-binding'
const programmes=[{id:'a',title:'القيادة الإدارية'},{id:'b',title:'إدارة المشاريع'},{id:'foreign',title:'علوم الحاسوب'}]
const binding:CampusReadBinding={actorId:'owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'e-a'},{programId:'b',enrollmentId:'e-b'}],admissions:[{programId:'a',admissionId:'a-a'},{programId:'b',admissionId:'a-b'}],publicProgramIds:['foreign']}
test('finance and admission wire shape is closed; no ID or mutation parameter',()=>{
  for(const input of [{field:'current_invoice',programmeRef:'a'},{field:'current_invoice',programmeRef:'selected',programId:'a'},{field:'charge',programmeRef:'only'},{field:'current_invoice',programmeRef:'selected',actorId:'other'},{field:'current_invoice',programmeRef:'selected',action:'pay'},null])expect(parse('finance.invoices','programme',input)).toBeUndefined()
  expect(parse('finance.installments','account',{field:'plan_paid'})).toEqual({service:'finance.installments',field:'plan_paid'})
  expect(parse('admissions.cohort_launch','account',{})).toBeUndefined()
  expect(parse('admissions.status','account',{field:'overview'})).toEqual({service:'admissions.status',field:'overview'})
  expect(parse('admissions.status','account',{})).toBeUndefined()
  expect(parse('admissions.status','account',{field:'invalid'})).toBeUndefined()
  expect(parse('admissions.status','programme',{field:'documents',programmeRef:'only'})).toEqual({service:'admissions.status',field:'documents',programmeRef:'only'})
  expect(parse('admissions.status','programme',{field:'study_mode',programmeRef:'named'})).toEqual({service:'admissions.status',field:'study_mode',programmeRef:'named'})
  expect(parse('admissions.status','programme',{field:'status',programmeRef:'prior'})).toEqual({service:'admissions.status',field:'status',programmeRef:'prior'})
  expect(parse('finance.invoices','programme',{field:'current_invoice',purpose:'tuition',programmeRef:'only'})).toEqual({service:'finance.invoices',field:'current_invoice',purpose:'tuition',programmeRef:'only'})
  expect(parse('finance.invoices','account',{field:'invoice_overview',purpose:'application_fee'})).toEqual({service:'finance.invoices',field:'invoice_overview',purpose:'application_fee'})
  expect(parse('finance.invoices','account',{field:'payment_status',purpose:'accreditation'})).toEqual({service:'finance.invoices',field:'payment_status',purpose:'accreditation'})
  expect(parse('finance.invoices','account',{field:'current_invoice',purpose:'unknown'})).toBeUndefined()
})
test('same natural continuation resolves a prior explicit programme instead of selected',()=>{
  const prior=parse('finance.invoices','programme',{field:'current_invoice',programmeRef:'prior'})!
  expect(scope(prior,'programme',binding,programmes,'طيب قديش؟','فاتورتي في إدارة المشاريع','a')).toEqual({kind:'programme',programId:'b'})
  expect(scope(prior,'programme',binding,programmes,'طيب قديش؟',undefined,'a')).toEqual({kind:'clarify'})
  expect(scope(prior,'programme',binding,programmes,'طيب قديش؟','فاتورتي في علوم الحاسوب','a')).toEqual({kind:'denied'})
  expect(scope(prior,'programme',binding,programmes,'طيب قديش؟','فاتورتي في إدارة المشاريع و القيادة الإدارية','a')).toEqual({kind:'clarify'})
  const selected=parse('finance.invoices','programme',{field:'current_invoice',programmeRef:'selected'})!
  expect(scope(selected,'programme',binding,programmes,'طيب قديش؟','فاتورتي في إدارة المشاريع','a')).toEqual({kind:'clarify'})
  expect(scope(selected,'programme',binding,programmes,'طيب قديش؟',undefined,'foreign')).toEqual({kind:'denied'})
})
test('programme names, ownership and explicit no-target policy are independent of requested field',()=>{
  const named=parse('admissions.status','programme',{field:'status',programmeRef:'named'})!
  expect(scope(named,'programme',binding,programmes,'شو صار بطلبي في إدارة المشاريع؟',undefined,'a')).toEqual({kind:'programme',programId:'b'})
  expect(scope(named,'programme',binding,programmes,'شو صار بطلبي في علوم الحاسوب؟',undefined,'a')).toEqual({kind:'denied'})
  expect(scope(named,'programme',binding,programmes,'شو صار بطلبي في إدارة المشاريع الرقمية؟',undefined,'a')).toEqual({kind:'clarify'})
  const only=parse('admissions.cohort_launch','programme',{programmeRef:'only'})!
  expect(scope(only,'programme',binding,programmes,'متى بنبلش؟',undefined,'a')).toEqual({kind:'clarify'})
  expect(scope(only,'programme',{...binding,enrolled:[binding.enrolled[0]],admissions:[binding.admissions[0]]},programmes,'متى بنبلش؟',undefined,undefined)).toEqual({kind:'programme',programId:'a'})
  for(const role of ['ADMIN','SUPERVISOR','GUEST','VISITOR','DISABLED','UNVERIFIED'])expect(scope(named,'programme',{...binding,role},programmes,'إدارة المشاريع',undefined,'b')).toEqual({kind:'denied'})
})
test('closed finance fields preserve exact reader focus and paid-vs-remaining distinction',()=>{
  for(const [field,expected] of [['current_invoice','invoice'],['invoice_overview','invoice-overview'],['payment_status','payment-status'],['due_date','due-date']] as const)expect(focus(parse('finance.invoices','programme',{field,programmeRef:'only'})!)).toBe(expected)
  const paid=parse('finance.installments','programme',{field:'plan_paid',programmeRef:'only'})!
  const remaining=parse('finance.installments','programme',{field:'plan_remaining',programmeRef:'only'})!
  expect(paid).not.toEqual(remaining)
  expect(focus(paid)).toBe('plan');expect(focus(remaining)).toBe('plan')
  expect(focus(parse('finance.installments','programme',{field:'requests',programmeRef:'only'})!)).toBe('installments')
})
