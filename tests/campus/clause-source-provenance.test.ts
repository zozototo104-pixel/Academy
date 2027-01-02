import {expect,test} from 'bun:test'
import {bindCampusResultsToClauses,campusClauseReads,type CampusClauseRead,type CampusSourceOperation} from '../../src/lib/campus-clause-source'
const invoiceA={tool:'finance.invoices',scope:'private-program-a'},invoiceB={tool:'finance.invoices',scope:'private-program-b'}
const exam1={tool:'exams.attempts',scope:'private-program-a',ordinal:1},exam2={...exam1,ordinal:2}
const plan={tool:'training.plan',scope:'private-program-a'}
const allowed=new Set(['finance.invoices','finance.installments','exams.attempts','training.plan'])
const clauses:CampusClauseRead[]=[
  {index:1,state:'resolved',operations:[invoiceA]},
  {index:2,state:'clarify',operations:[invoiceB]},
  {index:3,state:'resolved',operations:[exam2,plan]},
  {index:4,state:'excluded',operations:[exam1]},
  {index:5,state:'resolved',operations:[invoiceA]},
]
const answer=<T>(operation:CampusSourceOperation,...facts:T[])=>({operation,outcome:'answer' as const,facts})
test('a reader is authorized by exact operation, scope and target, never by desk or unresolved neighbours',()=>{
  expect(campusClauseReads(clauses,allowed)).toEqual([invoiceA,exam2,plan])
})
test('binding preserves requested order and does not substitute another programme, ordinal or sibling operation',()=>{
  const bound=bindCampusResultsToClauses(clauses,[
    answer(invoiceA,'invoice A','invoice A second row'),
    answer(invoiceB,'invoice B'),
    answer(exam1,'exam 1'),
    answer(plan,'plan'),
    answer({tool:'finance.installments',scope:'private-program-a'},'sibling')
  ],allowed)
  expect(bound.map(part=>part.results.flatMap(r=>r.facts))).toEqual([['invoice A','invoice A second row'],[],['plan'],[],['invoice A','invoice A second row']])
  expect(bound.map(part=>part.index)).toEqual([1,2,3,4,5])
  expect(bound[2].missing).toEqual([exam2])
})
test('a verified empty result is different from a missing source result; repeated reads preserve clause copies',()=>{
  const result=bindCampusResultsToClauses(clauses,[
    {operation:invoiceA,outcome:'empty',facts:[]},
    {operation:exam2,outcome:'unavailable',facts:[]},
  ],allowed)
  expect(result[0].results.map(r=>r.outcome)).toEqual(['empty'])
  expect(result[0].missing).toEqual([])
  expect(result[2].results.map(r=>r.outcome)).toEqual(['unavailable'])
  expect(result[2].missing).toEqual([plan])
  expect(result[4].results.map(r=>r.outcome)).toEqual(['empty'])
})
test('invalid indexes, unknown tools, empty scope or invalid ordinal fail closed before key creation',()=>{
  expect(()=>campusClauseReads([...clauses,{index:1,state:'resolved',operations:[invoiceB]}],allowed)).toThrow('INVALID_CAMPUS_CLAUSE_INDEX')
  for(const ordinal of [0,1.5,NaN,Infinity,-1]){
    const invalid={...exam2,ordinal}
    expect(()=>campusClauseReads([{index:1,state:'resolved',operations:[invalid]}],allowed)).toThrow('INVALID_CAMPUS_SOURCE_OPERATION')
    expect(()=>bindCampusResultsToClauses(clauses,[answer(invalid,'bad')],allowed)).toThrow('INVALID_CAMPUS_SOURCE_OPERATION')
  }
  for(const invalid of [{tool:'invalid',scope:'private-program-a'},{tool:'finance.invoices',scope:''}]){
    expect(()=>campusClauseReads([{index:1,state:'resolved',operations:[invalid]}],allowed)).toThrow('INVALID_CAMPUS_SOURCE_OPERATION')
    expect(()=>bindCampusResultsToClauses(clauses,[answer(invalid,'bad')],allowed)).toThrow('INVALID_CAMPUS_SOURCE_OPERATION')
  }
  const emptyPlan:CampusClauseRead[]=[{index:1,state:'resolved',operations:[]}]
  expect(campusClauseReads(emptyPlan,allowed)).toEqual([])
  expect(bindCampusResultsToClauses(emptyPlan,[],allowed)).toEqual([{index:1,state:'clarify',results:[],missing:[]}])
})
test('two reader results are rejected, not merged; multiple legitimate rows belong to one result',()=>{
  expect(()=>bindCampusResultsToClauses(clauses,[
    {operation:invoiceA,outcome:'empty',facts:[]},answer(invoiceA,'contradiction')
  ],allowed)).toThrow('DUPLICATE_CAMPUS_SOURCE_RESULT')
  expect(()=>bindCampusResultsToClauses(clauses,[answer(invoiceA)],allowed)).toThrow('INVALID_CAMPUS_SOURCE_RESULT')
})
test('duplicate reads bind independent result copies so downstream masking cannot alter another clause or source',()=>{
  const original={value:'source',nested:{code:'original'}}
  const bound=bindCampusResultsToClauses(clauses,[answer(invoiceA,original)],allowed)
  bound[0].results[0].facts[0].nested.code='masked'
  expect(bound[4].results[0].facts[0].nested.code).toBe('original')
  expect(original.nested.code).toBe('original')
})

test('same tool and programme do not collapse distinct semantic targets, including a target and its aggregate',()=>{
  const a={...invoiceA,target:'specific-reference-a'},b={...invoiceA,target:'specific-reference-b'}
  const requested:CampusClauseRead[]=[
    {index:1,state:'resolved',operations:[a]},
    {index:2,state:'resolved',operations:[b]},
    {index:3,state:'resolved',operations:[invoiceA]},
    {index:4,state:'resolved',operations:[a]},
  ]
  expect(campusClauseReads(requested,allowed)).toEqual([a,b,invoiceA])
  const bound=bindCampusResultsToClauses(requested,[answer(a,'target A'),answer(b,'target B'),answer(invoiceA,'aggregate')],allowed)
  expect(bound.map(part=>part.results.flatMap(r=>r.facts))).toEqual([['target A'],['target B'],['aggregate'],['target A']])
  expect(()=>campusClauseReads([{index:1,state:'resolved',operations:[{...a,target:''}]}],allowed)).toThrow('INVALID_CAMPUS_SOURCE_OPERATION')
})
