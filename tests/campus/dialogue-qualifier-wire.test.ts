import {expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding} from '@/lib/campus-shared-understanding'
import {planCampusDialogueTools} from '@/lib/campus-dialogue-turn'
import type {CampusContext} from '@/lib/campus-context'
import type {CampusReadBinding} from '@/lib/campus-read-binding'
const ticket='c'+'x'.repeat(24)
const context:CampusContext={role:'STUDENT',name:'QA',programs:[],cards:[]}
const binding:CampusReadBinding={actorId:'synthetic-owner',role:'STUDENT',enrolled:[],admissions:[],publicProgramIds:[]}
const select=async(question:string,decision:Record<string,unknown>,previous?:string,ambiguous=false)=>{
  const response={mode:'tools',decisions:[{index:1,text:question,polarity:'positive',owner:'self',scope:'account',...decision}]}
  return selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async opts=>{
    const original=JSON.parse(opts.history[0].text)
    expect(original.question).toBe(question)
    opts.validate?.(JSON.stringify(response))
    return JSON.stringify(response)
  },undefined,undefined,{question,previous,referenceContextAmbiguous:ambiguous})
}
test('qualified tools require closed qualifier before any execution decision',async()=>{
  for(const decision of [
    {service:'support.status'},
    {service:'support.status',qualifier:{kind:'specific',reference:{source:'current',slots:[1]}}},
    {service:'support.status',qualifier:{kind:'specific',reference:{source:'previous'}}},
    {service:'support.status',qualifier:{kind:'aggregate',category:'all',actorId:'other'}},
    {service:'director.case',qualifier:{kind:'booking'},scope:'public',owner:'public'},
    {service:'meetings.schedule',qualifier:{kind:'all'},scope:'programme'},
    {service:'finance.invoices',qualifier:{kind:'aggregate',category:'all'}},
  ]) {
    const chosen=await select('كيف الأمور عندكم؟',decision)
    expect(chosen.clauseDecisions).toEqual([])
  }
  const ambiguous=await select('طيب وين وصل؟',{service:'support.status',qualifier:{kind:'specific',reference:{source:'previous'}}},ticket,true)
  expect(ambiguous.clauseDecisions).toEqual([])
})
test('model-selected support follow-up binds exact prior reference, not aggregate',async()=>{
  const question='واللي حكينا فيه قبل شوي شو وضعه؟'
  const chosen=await select(question,{service:'support.status',qualifier:{kind:'specific',reference:{source:'previous'}}},'هذا الرقم '+ticket)
  const result=planCampusDialogueTools({desk:'reception',question},context,binding,Date.now()+5000,undefined,chosen)
  if(!result||result.overflow)throw Error('no ordered plan')
  const op=result.clauses[0].operations[0]
  const invoke=result.invocations.get(JSON.stringify(op))
  expect(invoke?.qualifier).toEqual({service:'support.status',kind:'specific',target:{kind:'specific',references:[ticket]}})
  expect(result.registry.verified(op.scope)?.actorId).toBe('synthetic-owner')
  expect(result.registry.verified(op.scope)?.kind).toBe('account')
  result.registry.dispose()
})
test('public director procedure and personal calendar use model purpose rather than clause wording',async()=>{
  const question='ممكن توضح الفرق؟'
  const director=await select(question,{service:'director.case',scope:'public',owner:'public',qualifier:{kind:'procedure'}})
  const meetings=await select(question,{service:'meetings.schedule',qualifier:{kind:'personal'}})
  for(const [choice,scope,expected] of [[director,'public',{service:'director.case',kind:'procedure'}],[meetings,'account',{service:'meetings.schedule',kind:'personal'}]] as const){
    const result=planCampusDialogueTools({desk:'reception',question},context,binding,Date.now()+5000,undefined,choice)
    if(!result||result.overflow)throw Error('no ordered plan')
    const op=result.clauses[0].operations[0]
    expect(result.invocations.get(JSON.stringify(op))?.qualifier).toEqual(expected)
    expect(result.registry.verified(op.scope)?.kind).toBe(scope)
    result.registry.dispose()
  }
})
