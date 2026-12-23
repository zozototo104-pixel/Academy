import assert from 'node:assert/strict'
import {test} from 'bun:test'
import {campusTurnDisposition as classify} from '../../src/components/campus/campus-reply-outcome'
const shows = (status: number, turn: Parameters<typeof classify>[1], outcome: string, retry: boolean, antecedent: boolean) =>
  assert.deepEqual(classify(status, turn), {outcome,retry,keepDraft:retry,useAsAntecedent:antecedent})
test('the six outcomes render exactly rather than interpreting the answer text', () => {
  for (const [outcome,retry,antecedent] of [['answer',false,true],['clarify',false,false],
    ['denied',false,false],['empty',false,false],['unavailable',true,false],
    ['confirmation_required',false,false]] as const) shows(200,{source:'records',outcome},outcome,retry,antecedent)
})
test('does not guess success for old failure replies whose reason is not shared', () => {
  shows(200,{source:'records'},'unavailable',true,false)
  shows(200,{source:'ai'},'answer',false,true)
  shows(200,{source:'records',outcome:'unknown-tag'},'unavailable',true,false)
  shows(200,{source:'ai',parts:[{outcome:'unknown',answer:'invalid'}]},'unavailable',true,false)
  shows(200,{source:'records',outcome:'answer',failureReason:'provider_timeout'},'unavailable',true,false)
})
test('access denial remains terminal and transport failures remain retryable', () => {
  for (const status of [401,403]) shows(status,{source:'ai',outcome:'answer'},'denied',false,false)
  for (const status of [503,500,429]) shows(status,undefined,'unavailable',true,false)
})
test('one unavailable part cannot erase a grounded answer or force a whole-turn retry', () => {
  const parts = [{outcome:'answer',answer:'مبلغ مثبت'}, {outcome:'unavailable',answer:'تعذرت قراءة الدعم'}]
  shows(200,{source:'records',outcome:'unavailable',parts},'answer',false,false)
  shows(200,{source:'records',outcome:'unavailable',parts:[...parts].reverse()},'answer',false,false)
  shows(200,{source:'records',parts:[parts[1],parts[1]]},'unavailable',true,false)
  shows(200,{source:'records',parts:[parts[0],{outcome:'unknown',answer:'not trusted'}]},'unavailable',true,false)
  shows(200,{source:'records',parts:[parts[0],{outcome:'confirmation_required',answer:'افتح الخدمة'}]},'confirmation_required',false,false)
})
test('a compound turn blocks stale antecedents until one new explicit topic resolves', async () => {
  const {campusFollowUpFields: fields, nextCampusFollowUp: next} = await import('../../src/components/campus/campus-reply-outcome')
  const simple = {source:'records' as const,outcome:'answer'}
  const mixed = {source:'records' as const,parts:[{outcome:'answer',answer:'مبلغ مثبت'}, {outcome:'unavailable',answer:'تعذّر الدعم'}]}
  const one = next({topics:[],ambiguous:false},200,simple,'ما فاتورتي؟')
  assert.equal(fields(one).previous,'ما فاتورتي؟')
  // Even a legacy composer that returns one prose block can identify
  // a multi-part turn via the server's explicit context marker.
  assert.deepEqual(fields(next(one,200,{...simple,contextAmbiguous:true},'موضوعان مستقلان')),{followUpContext:'ambiguous'})
  const compound = next(one,200,mixed,'كم فاتورتي وشو صار مع الدعم؟')
  assert.deepEqual(fields(compound),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(compound,503,undefined,'قديش؟')),{followUpContext:'ambiguous'})
  assert.deepEqual(fields(next(compound,200,{source:'records',outcome:'clarify'},'قديش؟')),{followUpContext:'ambiguous'})
  const resolved = next(compound,200,simple,'متى موعد المحاضرة؟')
  assert.deepEqual(fields(resolved),{previous:'متى موعد المحاضرة؟',history:['متى موعد المحاضرة؟']})
  assert.deepEqual(fields(next(resolved,403,undefined,'طلب خارج النطاق')),{followUpContext:'ambiguous'})
})
