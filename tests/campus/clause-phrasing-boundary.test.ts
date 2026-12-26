import {expect,test} from 'bun:test'
import {campusClauseFrame,verifyCampusClauseDocument,verifyCampusClausePhrasing} from '../../src/lib/campus-clause-phrasing'
const nonce='QaFrozen123'
const specs=[
  {index:1,allowed:['{{F1}}'],required:['{{F1}}']},
  {index:3,allowed:['{{F2}}','{{F3}}'],required:['{{F2}}']},
]
function frame(index:number,text:string,nonceOverride=nonce){
  return [campusClauseFrame(nonceOverride,index),text,campusClauseFrame(nonceOverride,index,true)].join('\n')
}
const verify=(raw:string)=>verifyCampusClausePhrasing(raw,nonce,specs,text=>!/\p{Nd}|PRIVATE|https?:/u.test(text.replace(/\{\{F\d+\}\}/g,'')))
const outcomes=(raw:string)=>verify(raw).map(part=>part.outcome)
const reasons=(raw:string)=>verify(raw).map(part=>part.outcome==='answer'?'answer':part.reason)
test('only ordered self-contained frames with their own protected slots are accepted',()=>{
  const result=verify(frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}} {{F3}}'))
  expect(result.map(p=>p.index)).toEqual([1,3])
  expect(result.map(p=>p.outcome)).toEqual(['answer','answer'])
  expect(reasons(frame(3,'{{F2}}')+'\n'+frame(1,'{{F1}}'))).toEqual(['boundary','boundary'])
})
test('cross-clause and unknown slots, unknown or malformed boundaries and outside prose close the entire generated answer',()=>{
  for(const invalid of [
    frame(1,'{{F1}} {{F2}}')+'\n'+frame(3,'{{F2}}'),
    frame(1,'{{F1}}')+'\n'+frame(3,'{{F99}}'),
    frame(1,'{{F1}}')+'\n'+frame(2,'{{F2}}'),
    frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}}','OtherNonce1'),
    'نص خارج الحدود\n'+frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}}'),
    campusClauseFrame(nonce,1)+'\n{{F1}}\n'+frame(3,'{{F2}}'),
    frame(1,'{{F1}}')+'\n'+campusClauseFrame(nonce,3)+'\n{{F2}}',
    frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}} {{Fxyz}}'),
    frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}} [[not a frame]]'),
  ])expect(reasons(invalid)).toEqual(['boundary','boundary'])
})
test('one missing fully bounded frame, duplicate frame, missing/duplicate required slot or bad prose is local only',()=>{
  expect(reasons(frame(3,'{{F2}}'))).toEqual(['missing','answer'])
  expect(reasons(frame(1,'{{F1}}')+'\n'+frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['duplicate','answer'])
  expect(reasons(frame(1,'{{F1}} {{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['duplicate_slot','answer'])
  expect(reasons(frame(1,'{{F1}}')+'\n'+frame(3,'{{F3}}'))).toEqual(['answer','missing_slot'])
  expect(reasons(frame(1,'درجة 91 {{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['invalid_prose','answer'])
  expect(reasons(frame(1,'درجة ٩١ {{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['invalid_prose','answer'])
  expect(reasons(frame(1,'درجة ۹۱ {{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['invalid_prose','answer'])
  expect(reasons(frame(1,'PRIVATE {{F1}}')+'\n'+frame(3,'{{F2}}'))).toEqual(['invalid_prose','answer'])
  expect(outcomes(frame(1,'{{F1}}'))).toEqual(['answer','unavailable'])
})
test('the server itself may not assign the same fact slot to two different clause owners',()=>{
  const impossible=[{index:1,allowed:['{{F1}}'],required:['{{F1}}']},{index:3,allowed:['{{F1}}'],required:['{{F1}}']}]
  expect(verifyCampusClausePhrasing(frame(1,'{{F1}}')+'\n'+frame(3,'{{F1}}'),nonce,impossible,()=>true)
    .map(result=>result.outcome==='answer'?'answer':result.reason)).toEqual(['boundary','boundary'])
})

test('checker exceptions close the generated answer instead of restoring any protected slot',()=>{
  expect(verifyCampusClausePhrasing(frame(1,'{{F1}}')+'\n'+frame(3,'{{F2}}'),nonce,specs,(_text,spec)=>{
    if(spec.index===3)throw Error('synthetic checker failure')
    return true
  }).map(part=>part.outcome==='answer'?'answer':part.reason)).toEqual(['boundary','boundary'])
})

test('structured documents retain the same closed slot ownership, local failures and ordered boundaries',()=>{
  const doc=(parts:unknown)=>verifyCampusClauseDocument(JSON.stringify({nonce,parts}),nonce,specs,text=>!/\p{Nd}/u.test(text.replace(/\{\{F\d+\}\}/g,'')))
  const first={index:1,text:'{{F1}} بحسب السجل'}, third={index:3,text:'{{F2}} بحسب السجل'}
  expect(doc([first,third]).map(r=>r.outcome)).toEqual(['answer','answer'])
  expect(doc([third]).map(r=>r.outcome)).toEqual(['unavailable','answer'])
  expect(doc([first,{...third,text:'{{F2}} 99'}]).map(r=>r.outcome)).toEqual(['answer','unavailable'])
  for(const malformed of [[{...first,text:'{{F2}}'},third],[third,first],[first,{...third,action:'approve'}],[first,{index:2,text:'{{F2}}'}],[first,{...third,text:'{{F2}} [[Cfake:1]]'}]])
    expect(doc(malformed).map(r=>r.outcome)).toEqual(['unavailable','unavailable'])
})

test('duplicate JSON keys and wrong nonce fail closed before wire conversion',()=>{
  const verifyDocument=(raw:string)=>verifyCampusClauseDocument(raw,nonce,specs,()=>true).map(r=>r.outcome)
  expect(verifyDocument('{"nonce":"QaFrozen123","nonce":"QaFrozen123","parts":[{"index":1,"text":"{{F1}}"},{"index":3,"text":"{{F2}}"}]}')).toEqual(['unavailable','unavailable'])
  expect(verifyDocument('{"nonce":"QaFrozen123","parts":[{"index":1,"text":"ignored","text":"{{F1}}"},{"index":3,"text":"{{F2}}"}]}')).toEqual(['unavailable','unavailable'])
  expect(verifyDocument('{"nonce":"OtherNonce1","parts":[{"index":1,"text":"{{F1}}"},{"index":3,"text":"{{F2}}"}]}')).toEqual(['unavailable','unavailable'])
  expect(verifyDocument(JSON.stringify({nonce,parts:[{index:1,text:'قال "text": {{F1}}'},{index:3,text:'{{F2}}'}]}))).toEqual(['answer','answer'])
})
