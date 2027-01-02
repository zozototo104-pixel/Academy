/// <reference types="bun-types" />
import {test,expect} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'

// شواهد المسار المدمج (عزل الشكل + تحويل alias): كل حالة تشهد على الضمان،
// لا على ما يفعله الكود اليوم: صفر قراءة/فعل من البند المعزول، وأثر استيضاح
// مرئي، والحراس القائمة كما هي. لا تُعدّل هذه الشواهد سلوك الإنتاج.

const q1='شو الواجبات اللي عليّ؟'
const q2='شو وضع فاتورتي؟'
const pool=[
  {index:1,operationText:q1,desk:'finance-scholarships'},
  {index:2,operationText:q2,desk:'finance-scholarships'},
]
const clean={index:2,text:q2,owner:'self',scope:'account',polarity:'positive',service:'finance.invoices',parameters:{field:'current_invoice'}}
const malformed={index:1,text:q1,owner:'self',scope:'account',polarity:'positive',service:'assignments.list',student:'S-1'}

async function runTurn(decisions:unknown[],question=`${q1} ${q2}`,role='STUDENT'){
  const r=await selectCampusSharedUnderstanding(pool,role,async opts=>{
    const raw=JSON.stringify({mode:'tools',decisions})
    opts.validate?.(raw)
    return raw
  },Date.now()+5000,undefined,{question})
  return r
}
const clause=(r:any,index:number)=>r.clauseDecisions.find((c:any)=>c.index===index)

test('التداخل: بند معطوب يتشارك هوية بند نظيف يرفض الدور كله ولا يقرأ',async()=>{
  const r=await runTurn([malformed,{...clean,index:1,text:q1}])
  expect(r.failureReason).toBe('understanding_invalid')
  expect(r.selections.size).toBe(0)
  expect(r.fields.size).toBe(0)
})

test('النفي: بند معطوب منفيّ لا ينتج قراءة ولا يُنسب إليه فعل',async()=>{
  const r=await runTurn([{...malformed,polarity:'negative'},clean])
  expect(r.selections.has(1)).toBe(false)
  expect(r.selections.get(2)).toBe('finance.invoices')
  const bad=clause(r,1)
  expect(bad?.blocked).toBe('clarify')
  expect(bad?.action).toBeUndefined()
  expect(bad?.service).toBeUndefined()
})

test('الطلب غير المرسّى: بند بلا رسو لا يُقرأ ولا يُنقذ الدور',async()=>{
  const r=await runTurn([{...malformed,text:'نص غير موجود في السؤال'},clean],q1)
  expect(r.selections.size).toBe(0)
  expect(r.fields.size).toBe(0)
})

test('فعل غير مصرّح في بند معطوب لا يُنفّذ ولا يظهر كفعل',async()=>{
  const action={kind:'open_admin_campus',section:'requests',student:'S-1'}
  const r=await runTurn([{...malformed,service:undefined,action},clean])
  const bad=clause(r,1)
  expect(bad?.action).toBeUndefined()
  expect(bad?.blocked).toBe('clarify')
  expect(r.selections.get(2)).toBe('finance.invoices')
})

test('فشل الإصلاح: إصلاح يعيد شكلًا معطوبًا لا ينتج قراءة',async()=>{
  let calls=0
  const r=await selectCampusSharedUnderstanding(pool,'STUDENT',async opts=>{
    calls+=1
    const raw=calls===1
      ? JSON.stringify({mode:'tools',decisions:[malformed,{...clean,service:'library.loans'}]})
      : JSON.stringify({mode:'tools',decisions:[{...malformed,text:'إصلاح معطوب',index:1},clean]})
    opts.validate?.(raw)
    return raw
  },Date.now()+5000,undefined,{question:`${q1} ${q2}`})
  expect(r.selections.size).toBe(0)
  expect(r.fields.size).toBe(0)
})
