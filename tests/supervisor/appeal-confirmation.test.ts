import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createSupervisorReviewRevision, supervisorAppealDecision, supervisorAppealFingerprint, supervisorAppealKey, sendSupervisorAppealOnce, supervisorAdjustmentFingerprint, supervisorAdjustmentDecision, sendSupervisorAdjustmentOnce, type SupervisorAdjustmentRow, type SupervisorAppealRow } from '../../src/lib/supervisor-appeal-confirmation'
import { runAdminSensitiveAction } from '../../src/lib/admin-sensitive-actions'
const row:SupervisorAppealRow={type:'UNIT',id:'synthetic-attempt',student:{id:'qa-student',name:'طالب اختبار'},exam:{id:'qa-exam',title:'اختبار وحدة',programId:'qa-program',programTitle:'برنامج اختبار'},score:50,finalScore:null,appealReason:'synthetic',appealedAt:'2026-12-24T10:00:00Z'}
const draft={finalScore:'88',response:'رد اصطناعي'}
const defer=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve}}
describe('supervisor appeal decision confirmation',()=>{
 test('exact student, programme, effect and proposed grade; no unverified grade',()=>{
  const accepted=supervisorAppealDecision(row,draft,'APPROVE')!
  for(const value of ['طالب اختبار','برنامج اختبار','اختبار وحدة','50%','88%','رد اصطناعي']) expect(accepted.description).toContain(value)
  expect(accepted.payload).toEqual({type:'UNIT',attemptId:row.id,action:'APPROVE',response:draft.response,finalScore:88})
  expect(supervisorAppealDecision(row,draft,'REJECT')?.description).toContain('الإبقاء على النتيجة الحالية')
  expect(supervisorAppealDecision(row,{...draft,finalScore:'88.888'},'APPROVE')?.payload.finalScore).toBe(88.9)
  expect(supervisorAppealDecision(row,{...draft,finalScore:'88.888'},'APPROVE')?.description).toContain('88.9%')
  expect(supervisorAppealDecision(row,{...draft,finalScore:'99x'},'APPROVE')).toBeNull()
  expect(supervisorAppealDecision(row,{...draft,finalScore:'101'},'APPROVE')).toBeNull()
  expect(supervisorAppealDecision({...row,exam:{...row.exam,programId:undefined}},draft,'APPROVE')).toBeNull()
  expect(supervisorAppealKey(row)).not.toBe(supervisorAppealKey({...row,type:'PROGRAM'}))
 })
 test('fresh source identity/score/appeal fingerprint changes invalidate the old decision',()=>{
  for(const other of [{...row,student:{...row.student,id:'other'}},{...row,exam:{...row.exam,programId:'other'}},{...row,score:51},{...row,appealReason:'changed'},{...row,appealedAt:'changed'}]) expect(supervisorAppealFingerprint(other)).not.toBe(supervisorAppealFingerprint(row))
 })
 test('cancel, competing click and scope switch before confirm issue zero mutations',async()=>{
  const lock={current:false};let sends=0;let current=true;const choice=defer<boolean>()
  const op={isCurrent:()=>current,confirm:()=>choice.promise,execute:async()=>{sends++}}
  const pending=runAdminSensitiveAction(lock,op);expect(await runAdminSensitiveAction(lock,op)).toBe('busy');expect(sends).toBe(0)
  current=false;choice.resolve(true);expect(await pending).toBe('stale');expect(sends).toBe(0)
  current=true;expect(await runAdminSensitiveAction(lock,{...op,confirm:async()=>false})).toBe('cancelled');expect(sends).toBe(0)
 })
 test('one existing PATCH payload only; uncertain response never retries',async()=>{
  let calls=0;const decision=supervisorAppealDecision(row,draft,'APPROVE')!
  await sendSupervisorAppealOnce(async(url,init)=>{calls++;expect(url).toBe('/api/supervisor/appeals');expect(init.method).toBe('PATCH');expect(JSON.parse(String(init.body))).toEqual(decision.payload);return new Response(JSON.stringify({ok:true}))},decision.payload)
  expect(calls).toBe(1)
  await expect(sendSupervisorAppealOnce(async()=>{calls++;throw Error('lost response')},decision.payload)).rejects.toThrow('lost response');expect(calls).toBe(2)
 })
 test('real supervisor UI requires same scoped fresh appeal before sending and keeps official route',()=>{
  const ui=readFileSync('src/components/aact/SupervisorGradeReviewTab.tsx','utf8'),api=readFileSync('src/app/api/supervisor/appeals/route.ts','utf8')
  expect(ui).toContain('runAdminSensitiveAction(appealLock')
  expect(ui).toContain('fresh.actorId!==opening?.actorId')
  expect(ui).toContain('supervisorAppealFingerprint(row)!==fingerprint')
  expect(ui).toContain('sendSupervisorAppealOnce(fetch,decision.payload)')
  expect(ui).toContain('نتيجة القرار غير مؤكدة')
  expect(api).toContain('resolveExamAppeal(actor, type, attemptId, action, String(body?.response || \'\'), body?.finalScore)')
 })
})

describe('grade review also confirms indirect appeal resolution',()=>{
 const detail:SupervisorAdjustmentRow={...row,status:'GRADED',appealStatus:'PENDING',answers:[{answerId:'synthetic-answer',order:1,points:2,maxPoints:5}]}
 test('names exact target and grade effect, including possible appeal closure',()=>{
  const decision=supervisorAdjustmentDecision(detail,{'synthetic-answer':'7'})!
  for(const value of ['طالب اختبار','برنامج اختبار','اختبار وحدة','2 ← 5','التماس معلّق'])expect(decision.description).toContain(value)
  expect(decision.payload).toEqual({type:'UNIT',attemptId:row.id,scores:{'synthetic-answer':5}})
  expect(supervisorAdjustmentDecision(detail,{'other':'2'})).toBeNull()
  expect(supervisorAdjustmentDecision(detail,{'synthetic-answer':'NaN'})).toBeNull()
  expect(supervisorAdjustmentFingerprint(detail)).not.toBe(supervisorAdjustmentFingerprint({...detail,appealStatus:'NONE'}))
  expect(supervisorAdjustmentFingerprint(detail)).not.toBe(supervisorAdjustmentFingerprint({...detail,answers:[{...detail.answers[0],points:3}]}))
 })
 test('only one official grade review PATCH, no retry on uncertainty',async()=>{
  let sends=0
  const decision=supervisorAdjustmentDecision(detail,{'synthetic-answer':'4'})!
  expect(await sendSupervisorAdjustmentOnce(async(url,init)=>{sends++;expect(url).toBe('/api/supervisor/grade-review');expect(init.method).toBe('PATCH');expect(JSON.parse(String(init.body))).toEqual(decision.payload);return new Response(JSON.stringify({ok:true,score:80,passed:true}))},decision.payload)).toEqual({score:80,passed:true})
  expect(sends).toBe(1)
  await expect(sendSupervisorAdjustmentOnce(async()=>{sends++;throw Error('lost response')},decision.payload)).rejects.toThrow('lost response')
  expect(sends).toBe(2)
 })
 test('real grade adjustment UI confirms and rechecks current detail; official saving remains unchanged',()=>{
  const ui=readFileSync('src/components/aact/SupervisorGradeReviewTab.tsx','utf8'),api=readFileSync('src/app/api/supervisor/grade-review/route.ts','utf8')
  expect(ui).toContain('تأكيد مراجعة الدرجات وأثرها على الالتماس')
  expect(ui).toContain('supervisorAdjustmentFingerprint(fresh.attempt)!==fingerprint')
  expect(ui).toContain('sendSupervisorAdjustmentOnce(fetch,decision.payload)')
  expect(api).toContain('applyScoreAdjustments(actor, type, attemptId, scores)')
 })
})

describe('supervisor review read epoch',()=>{
 test('a captured cleanup invalidates the latest reload and every earlier read',()=>{
  const scope=createSupervisorReviewRevision()
  const first=scope.advance()
  const cleanup=scope.invalidate
  const later=scope.advance()
  expect(scope.snapshot()).toBe(later)
  cleanup()
  expect(scope.snapshot()).toBeGreaterThan(later)
  expect(scope.snapshot()).not.toBe(first)
  const next=scope.advance()
  expect(next).toBeGreaterThan(later)
  expect(scope.snapshot()).toBe(next)
 })
 test('scope cleanup during confirmation sends nothing even after returning to the same target',async()=>{
  const scope=createSupervisorReviewRevision(),lock={current:false},confirm=defer<boolean>()
  const original=scope.advance()
  let sends=0
  const decision=runAdminSensitiveAction(lock,{isCurrent:()=>scope.snapshot()===original,confirm:()=>confirm.promise,execute:async()=>{sends++}})
  scope.invalidate();scope.advance()
  confirm.resolve(true)
  expect(await decision).toBe('stale')
  expect(sends).toBe(0)
  const ui=readFileSync('src/components/aact/SupervisorGradeReviewTab.tsx','utf8')
  expect(ui).toContain('return revisionScope.invalidate')
  expect(ui).toContain('scope.revision!==loadRevision.current.snapshot()')
  expect(ui).toContain('scope.revision===loadRevision.current.snapshot()')
 })
})
