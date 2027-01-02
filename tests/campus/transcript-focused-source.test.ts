import {expect,test} from 'bun:test'

test('focused official transcript selects only authorized status or grade fields; admission ambiguity never widens the calculator',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'owner',email:'owner@example.test',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}
    let status='ACTIVE',stored=null,grade=0,admissionId='adm',admissions=[{id:'adm',approvedAt:new Date()}],queries=[],calculator=[],missing=false
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findFirst:async({where,select})=>{
        assert.deepEqual(where,{id:'en',programId:'p',userId:'owner'})
        assert.deepEqual(select.program,{select:{titleAr:true}});queries.push(['enrollment',Object.keys(select).sort()])
        if(missing)return null
        const row={id:'en',programId:'p',status,program:{titleAr:'QA programme'},admissionId,finalScore:stored}
        return Object.fromEntries(Object.keys(select).map(k=>[k,row[k]]))
      }},
      admissionApplication:{findMany:async({where,select})=>{
        assert.deepEqual(where,{userId:'owner',email:'owner@example.test',programId:'p',status:{not:'REJECTED'},...(admissionId?{id:admissionId}:{})})
        assert.deepEqual(select,{id:true,approvedAt:true});queries.push(['admission',Object.keys(select).sort()])
        return admissionId?admissions.filter(a=>a.id===admissionId):admissions
      }},
    }}))
    mock.module('@/lib/final-grade',()=>({calculateFinalGrade:async input=>{calculator.push(input);if(grade==='error')return null;return {score:grade}}}))
    const {readTranscriptFocusedRecord}=await import('./src/lib/transcript-focused-source')
    const read=focus=>readTranscriptFocusedRecord(actor,'p','en',focus)
    let result=await read('status')
    assert.deepEqual(result,{status:'ok',record:{enrollmentId:'en',programId:'p',title:'QA programme',status:'ACTIVE'}})
    assert.deepEqual(queries,[['enrollment',['id','program','programId','status']]])
    assert.equal(calculator.length,0)
    queries=[];result=await read('grade')
    assert.deepEqual(result,{status:'ok',record:{enrollmentId:'en',programId:'p',title:'QA programme',status:'ACTIVE',finalScore:0,gradeStatus:'recorded'}})
    assert.deepEqual(queries,[['enrollment',['admissionId','finalScore','id','program','programId','status']],['admission',['approvedAt','id']]])
    assert.deepEqual(calculator,[{userId:'owner',programId:'p',admissionId:'adm'}])
    admissionId='other';queries=[];calculator=[];result=await read('grade');assert.equal(result.record.gradeStatus,'unavailable');assert.equal(calculator.length,0)
    admissionId=null;admissions=[{id:'old',approvedAt:new Date()},{id:'new',approvedAt:null}];result=await read('grade');assert.equal(result.record.finalScore,0);assert.equal(calculator.at(-1).admissionId,'old')
    admissions=[{id:'old',approvedAt:new Date()},{id:'new',approvedAt:new Date()}];calculator=[];result=await read('grade');assert.equal(result.record.gradeStatus,'unavailable');assert.deepEqual(calculator,[])
    status='COMPLETED';stored=91;result=await read('grade');assert.equal(result.record.finalScore,91);assert.equal(result.record.gradeStatus,'historical');assert.deepEqual(calculator,[])
    status='WAITING_HUMAN_COHORT';stored=92;queries=[];result=await read('grade');assert.equal(result.record.gradeStatus,'pending');assert.equal(result.record.finalScore,null);assert.equal(queries.length,1);assert.deepEqual(calculator,[])
    missing=true;queries=[];assert.deepEqual(await read('status'),{status:'empty'});assert.equal(queries.length,1)
    actor={...actor,role:'ADMIN'};queries=[];assert.deepEqual(await read('grade'),{status:'denied'});assert.deepEqual(queries,[])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
