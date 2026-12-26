import {test} from 'bun:test'
import assert from 'node:assert/strict'
import {createDialogueReference} from '../../src/components/campus/campus-dialogue-reference'
import {makeCampusExamListSnapshot,resolveCampusExamTargets,CAMPUS_EXAM_REFERENCE_TTL_MS} from '../../src/lib/campus-exam-conversation'
import type {StudentExamFact} from '../../src/lib/student-exam-summary'

function exam(examId:string,remaining:number):StudentExamFact {
  return {examId,programId:'p',unitId:examId,kind:'UNIT',title:'امتحان',semester:1,
    gradeReviewPending:false,status:'AVAILABLE',attempts:{maximum:3,remaining,completed:3-remaining}}
}

test('follow-up uses the displayed order but counts attempts from the latest authorized record',()=>{
  const dialogue=createDialogueReference()
  const conversationId=dialogue.fields().conversationId
  assert.ok(conversationId)
  const scope={conversationId,actorId:'a',programId:'p',desk:'exams-appeals',sessionId:'first'}
  const snapshot=makeCampusExamListSnapshot(scope,[exam('B',3),exam('A',2)],0)
  assert.ok(snapshot)
  dialogue.accept({source:'ai',examReference:'opaque-ref'})
  // Intervening successful turns, a retry, then a return to the earlier topic.
  for(let i=0;i<9;i++) dialogue.accept(i===5 ? {source:'records',examReference:null} : {source:'ai'})
  assert.deepEqual(dialogue.fields(),{conversationId,examReference:'opaque-ref'})
  const now=[exam('A',1),exam('B',3)]
  const tools=[{name:'exams.attempts',ordinal:2}]
  const result=resolveCampusExamTargets(scope,snapshot,now,tools,1)[0]
  assert.equal(result.facts[0].examId,'A')
  assert.equal(result.facts[0].attempts.remaining,1)
  for(const key of Object.keys(scope)){
    assert.equal(resolveCampusExamTargets({...scope,[key]:'other'},snapshot,now,tools,1)[0].status,'needs_target')
  }
  assert.equal(resolveCampusExamTargets(scope,snapshot,now,tools,CAMPUS_EXAM_REFERENCE_TTL_MS)[0].status,'needs_target')
  assert.equal(resolveCampusExamTargets(scope,snapshot,now.slice(1),tools,1)[0].status,'needs_target')
})

test('unavailable replacement clears the handle and another mounted desk starts clean',()=>{
  const first=createDialogueReference()
  const second=createDialogueReference()
  assert.notEqual(first.fields().conversationId,second.fields().conversationId)
  for(const value of [null,'',{},'x'.repeat(65),'not a handle']){
    first.accept({source:'ai',examReference:'old'})
    first.accept({source:'ai',examReference:'new'})
    assert.equal(first.fields().examReference,'new')
    assert.ok(!second.fields().examReference)
    first.accept({source:'ai',examReference:value})
    assert.ok(!first.fields().examReference)
  }
})

test('a displayed official fallback list invalidates old exam order, but ordinary records do not',()=>{
 const r=createDialogueReference()
 r.accept({source:'ai',examReference:'old'})
 r.accept({source:'records',examReference:null})
 assert.equal(r.fields().examReference,'old')
 r.accept({source:'records',examReference:null,examReferenceReset:true})
 assert.equal(r.fields().examReference,undefined)
 r.accept({source:'ai',examReference:'new'})
 r.accept({source:'ai',examReference:null,examReferenceReset:true})
 assert.equal(r.fields().examReference,undefined)
})
