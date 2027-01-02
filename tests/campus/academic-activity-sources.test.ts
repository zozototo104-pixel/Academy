import {expect,test} from 'bun:test'
import {transcriptGrade,transcriptGradeFromRecord} from '../../src/lib/transcript-grade'
import {academicTranscriptToFacts,trainingPlanToFacts} from '../../src/lib/campus-academic-activity-facts'

test('training and transcript reuse the official selected programme sources without assigning new grades',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const programs=[{id:'p1',title:'برنامج قيادي',state:'active',study:true},{id:'p2',title:'برنامج منتظر',state:'waiting'}]
    let role='STUDENT',studyReads=[],transcriptReads=[],calls=0,understanding=0,supervisorReads=0,catalogReads=0,unavailableProgram=null,studyResult='ok',studyTrace=[],studySequence=[]
    const actor=()=>role==='GUEST'?null:{id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.invalid',emailVerifiedAt:new Date()}
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor(),getCurrentUser:async()=>actor()}))
    mock.module('@/lib/db',()=>({db:{enrollment:{findMany:async q=>{
      const rows=[{id:'e-p1',programId:'p1'},{id:'e-p2',programId:'p2'}]
      return rows.filter(r=>(!q.where.id?.in||q.where.id.in.includes(r.id))&&(!q.where.programId||q.where.programId===r.programId)&&q.where.userId==='owner')
    }}}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{supervisorReads++;throw Error('supervisorRecords must not run in AI mode')}}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.ok(services.length>0)
      return {context:{role,name:role==='GUEST'?null:'QA',programs:role==='GUEST'?[]:programs,cards:[]},
        binding:{actorId:user?.id??null,role,publicProgramIds:[],enrolled:role==='GUEST'?[]:[{programId:'p1',enrollmentId:'e-p1'},{programId:'p2',enrollmentId:'e-p2'}],admissions:[]},minimalBinding:true}}}))
    mock.module('@/lib/campus-study-plan',()=>({readCampusStudyPlanResult:async (id,scope)=>{
      // Each read must use the same live, bound registration, including
      // the two source guards; an empty result never authorizes a sibling.
      assert.equal(scope.actorId,'owner');assert.equal(scope.role,'STUDENT');assert.equal(scope.kind,'programme')
      assert.equal(scope.programId,id);assert.deepEqual(scope.enrollmentIds,['e-'+id])
      assert.deepEqual(scope.enrollmentPairs,[{programId:id,enrollmentId:'e-'+id}])
      studyReads.push(id)
      const state=studySequence.shift()??studyResult
      const status=state==='ok'&&id==='p2'?'empty':state
      studyTrace.push({id,status,compositions:calls})
      if(status==='throw')throw Error('synthetic unavailable')
      if(status!=='ok')return {status}
      return id==='p1'?{status:'ok',plan:{title:'برنامج قيادي',progress:'أكملت 2 وحدات',reading:[{title:'مادة مصرح بها',href:'/unit/unit-private'}],assignments:['واجب مخصص'],exams:['امتحان رسمي متاح']}}:{status:'empty'}}}))
    mock.module('@/lib/transcript-focused-source',()=>({readTranscriptFocusedRecord:async(user,id,enrollmentId)=>{assert.equal(user.id,'owner');assert.equal(enrollmentId,'e-'+id);transcriptReads.push(id);if(id===unavailableProgram)return {status:'unavailable'};const record=[{programId:'p1',enrollmentId:'e-p1',title:'برنامج قيادي',status:'ACTIVE',gradeStatus:'recorded',finalScore:74},{programId:'p2',enrollmentId:'e-p2',title:'برنامج منتظر',status:'ACTIVE',gradeStatus:'recorded',finalScore:99}].find(x=>x.programId===id);return record?{status:'ok',record}:{status:'empty'}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>{catalogReads++;return ''},buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      // Strip clause-frame nonces: random digits there are transport
      // metadata, not a leaked record value.
      assert.doesNotMatch(JSON.stringify({system:opts.system,history:opts.history}).replace(/\[\[\/?C[A-Za-z0-9]+:\d+\]\]/g,'').replace(/nonce[^,}]+/g,'nonce'),/private@example|SECRET PERSON|unit-private|مادة مصرح بها|واجب مخصص|74/)
      if(opts.system.includes('عقل فهم واحد')){
        understanding++
        const input=JSON.parse(opts.history[0].text),q=input.question
        const service=q.includes('سجلي الأكاديمي')?'academic-record.transcript':'training.plan'
        const d=text=>({index:1,text,polarity:'positive',owner:'self',service,confidence:0.95})
        const decisions=q==='شو سجلي الأكاديمي في برنامج قيادي، وشو سجلي الأكاديمي في برنامج منتظر؟'
          ?[d('شو سجلي الأكاديمي في برنامج قيادي'),d('شو سجلي الأكاديمي في برنامج منتظر')]
          :[d(q)]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions})
      }
      calls++
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      if(frames.length)return frames.map(f=>f[1]+'\nمن السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')+'\n'+f[5]).join('\n')
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من السجل '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,programId='p1')=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'academic-supervisor',question,programId})}));assert.equal(res.status,200);return res.json()}
    const assertStudyReads=(id,statuses,compositions)=>{
      assert.deepEqual(studyReads,statuses.map(()=>id))
      assert.deepEqual(studyTrace,statuses.map((status,i)=>({id,status,compositions:compositions[i]})))
      assert.equal(studySequence.length,0,'every scheduled authoritative read was consumed')
      studyReads=[];studyTrace=[]
    }
    for(const question of ['شو خطة التدريب في برنامج المحاسبة؟','شو أنشطة التدريب في برنامج منتظر؟','بدي أنشطة التدريب في البرنامج الثاني؟','شو التدريب في برنامج قيادي متقدم؟']){
      const result=await ask(question,'p1')
      if(question.includes('برنامج منتظر')){
        // AI-first named-programme resolution: the named waiting
        // programme is the authorized scope, so its empty training
        // state answers instead of the selected programme leaking.
        assert.equal(result.outcome,'empty',question)
        assertStudyReads('p2',['empty','empty','empty'],[0,0,0]);assert.deepEqual(result.parts.flatMap(p=>p.actions??[]),[])
      }else{
        assert.equal(result.outcome,'clarify',question)
        assertStudyReads('p1',[],[])
      }
      assert.equal(calls,0)
      assert.doesNotMatch(result.answer,/مادة مصرح بها/)
    }
    const training=await ask('شو أنشطة التدريب في برنامجي؟')
    assert.equal(training.source,'ai');assertStudyReads('p1',['ok','ok','ok'],[0,0,1]);assert.equal(transcriptReads.length,0)
    assert.match(training.answer,/مادة مصرح بها/);assert.match(training.answer,/واجب مخصص/);assert.match(training.answer,/لا يبدأ محاولة/)
    const wait=await ask('شو أنشطة التدريب في برنامجي؟','p2')
    assert.equal(wait.outcome,'empty');assert.doesNotMatch(wait.answer,/مادة مصرح بها/);assertStudyReads('p2',['empty','empty','empty'],[1,1,1]);assert.deepEqual(wait.parts.flatMap(p=>p.actions??[]),[])
    for (const [state,outcome] of [['empty','empty'],['denied','denied'],['throw','unavailable']]) {
      studyResult=state
      const result=await ask('شو أنشطة التدريب في برنامجي؟','p1')
      assert.equal(result.outcome,outcome);assert.doesNotMatch(result.answer,/مادة مصرح بها/)
      const statuses=state==='empty'?['empty','empty','empty']:[state]
      assertStudyReads('p1',statuses,statuses.map(()=>1))
      assert.deepEqual(result.parts.flatMap(p=>p.actions??[]),[])
    }
    // A waiting/empty snapshot is not permanent: independently exercise
    // both rechecks. No source facts from the later plan are substituted,
    // and a stale absence or a navigation link is never delivered.
    studyResult='ok'
    for(const later of ['ok','denied','unavailable']){
      for(const phase of [1,2]){
        const statuses=phase===1?['empty',later,'empty']:['empty','empty',later]
        studySequence=[...statuses]
        const result=await ask('شو أنشطة التدريب في برنامجي؟','p1')
        assert.equal(result.outcome,later==='denied'?'denied':'unavailable')
        assert.doesNotMatch(result.answer,/لا تظهر خطة تدريب نشطة|مادة مصرح بها|واجب مخصص/)
        assert.deepEqual([...result.actions,...result.parts.flatMap(p=>p.actions??[])],[])
        assertStudyReads('p1',statuses,[1,1,1])
      }
    }
    const record=await ask('شو سجلي الأكاديمي؟')
    assert.equal(record.source,'ai');assert.deepEqual(transcriptReads,['p1','p1','p1']);assert.match(record.answer,/74٪/);assert.doesNotMatch(record.answer,/99|private@example|SECRET PERSON/)
    assert.ok(record.parts[0].actions.some(a=>a.href==='/dashboard?tab=transcript&programId=p1&enrollmentId=e-p1'))
    // Unscoped multi-programme transcript clarifies before any read;
    // naming both programmes reads each bound scope independently.
    const unscoped=await ask('شو سجلي الأكاديمي؟',null)
    assert.equal(unscoped.outcome,'clarify');assert.deepEqual(transcriptReads,['p1','p1','p1'])
    const all=await ask('شو سجلي الأكاديمي في برنامج قيادي، وشو سجلي الأكاديمي في برنامج منتظر؟',null)
    assert.equal(all.source,'ai');assert.deepEqual([...transcriptReads.slice(3)].sort(),['p1','p1','p1','p2','p2','p2']);assert.match(all.answer,/74٪/);assert.match(all.answer,/99٪/)
    assert.ok(all.parts[0].actions.some(a=>a.href==='/dashboard?tab=transcript&programId=p1&enrollmentId=e-p1'))
    assert.ok(all.parts[1].actions.some(a=>a.href==='/dashboard?tab=transcript&programId=p2&enrollmentId=e-p2'))
    unavailableProgram='p2'
    const unavailable=await ask('شو سجلي الأكاديمي؟','p2')
    assert.equal(unavailable.outcome,'unavailable');assert.ok(![...unavailable.actions,...(unavailable.parts??[]).flatMap(x=>x.actions??[])].some(a=>a.href.includes('tab=transcript')))
    const partial=await ask('شو سجلي الأكاديمي في برنامج قيادي، وشو سجلي الأكاديمي في برنامج منتظر؟',null)
    assert.deepEqual(partial.parts.map(x=>x.outcome),['answer','unavailable'])
    assert.match(partial.answer,/74٪/);assert.doesNotMatch(partial.answer,/99٪/)
    assert.ok(partial.parts[0].actions.some(a=>a.href==='/dashboard?tab=transcript&programId=p1&enrollmentId=e-p1'))
    assert.ok(!partial.parts.flatMap(x=>x.actions??[]).some(a=>a.href.includes('programId=p2')))
    role='GUEST';calls=0;const understandingBefore=understanding
    const visitor=await ask('شو سجلي الأكاديمي؟',null)
    // AI-first allowlist: a guest cannot select the personal
    // transcript service, so it clarifies before binding/reader/
    // composition with zero record or catalogue reads.
    assert.equal(visitor.outcome,'unavailable');assert.equal(calls,0);assert.equal(understanding,understandingBefore+1) // positive private tool from guest is invalid model output
    assert.deepEqual([...transcriptReads].sort(),[...Array(9).fill('p1'),...Array(5).fill('p2')]);assert.equal(catalogReads,0,'personal sources must not import the public catalogue')
    assert.equal(supervisorReads,0)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

test('official transcript source applies the same owner lock with an optional programme scope; study plan respects activity state',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const queries=[];let active=true,studyRole='STUDENT',studyUnavailable=false
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'owner',name:'QA',email:'private@example.invalid',role:'STUDENT',emailVerifiedAt:new Date(),createdAt:new Date()})}))
    mock.module('@/lib/db',()=>({db:{admissionApplication:{findMany:async q=>{queries.push(q.where);return []}},enrollment:{findMany:async q=>{queries.push(q.where);return []}}}}))
    mock.module('@/lib/learning-material-policy',()=>({visibleStudyBooks:()=>({})}))
    mock.module('@/lib/final-grade',()=>({rawProgramAttemptScore:attempt=>attempt.score,calculateFinalGrade:async()=>null}))
    mock.module('@/lib/program-tracks',()=>({academicProfileFromRules:()=>({})}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async(...args)=>{
      assert.deepEqual(args,['p',true,true,'',true]);if(studyUnavailable)throw Error('synthetic source unavailable');return {role:studyRole,programs:[{id:'p',title:'برنامج',state:active?'active':'waiting',study:active}],cards:[]}
    }}))
    const {GET}=await import('./src/app/api/transcript/route')
    const req={nextUrl:new URL('https://campus.invalid/api/transcript?programId=p')}
    let r=await GET(req);assert.equal(r.status,404);assert.deepEqual(queries,[{userId:'owner',programId:'p'}]);queries.length=0
    for (const suffix of ['?programId=', '?programId','?programId=p&programId=q','?programId=p&programId=p','?programId=%2Fadmin','?programId=%20','?programId='+ 'a'.repeat(129)]) {
      r=await GET({nextUrl:new URL('https://campus.invalid/api/transcript'+suffix)})
      assert.equal(r.status,400,suffix);assert.deepEqual(queries,[],suffix)
    }
    r=await GET();assert.equal(r.status,200);assert.deepEqual(queries,[{userId:'owner'}])
    const {readCampusStudyPlan,readCampusStudyPlanResult}=await import('./src/lib/campus-study-plan')
    assert.equal((await readCampusStudyPlan('p')).title,'برنامج');active=false;assert.equal(await readCampusStudyPlan('p'),null);assert.equal((await readCampusStudyPlanResult('p')).status,'empty')
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    const {GET:studyRoute}=await import('./src/app/api/campus/study/plan/route')
    for(const suffix of ['', '?programId=', '?programId=p&programId=p','?programId=%2Fadmin']){
      const r=await studyRoute({nextUrl:new URL('https://campus.invalid/api/campus/study/plan'+suffix)})
      assert.equal(r.status,400,suffix)
    }
    const valid={nextUrl:new URL('https://campus.invalid/api/campus/study/plan?programId=p')}
    let hall=await studyRoute(valid);assert.equal(hall.status,404);assert.equal((await hall.json()).outcome,'empty')
    studyRole='GUEST';hall=await studyRoute(valid);assert.equal(hall.status,403);assert.equal((await hall.json()).outcome,'denied')
    studyRole='STUDENT';studyUnavailable=true;hall=await studyRoute(valid);assert.equal(hall.status,503);assert.equal((await hall.json()).outcome,'unavailable')
    studyUnavailable=false;active=true;assert.equal((await studyRoute(valid)).status,200)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

test('one recorded grade policy distinguishes historical score, pending components and an unavailable calculation',()=>{
  expect(transcriptGrade('ACTIVE',91,{score:null})).toEqual({status:'pending',score:null})
  expect(transcriptGrade('ACTIVE',91,null)).toEqual({status:'unavailable',score:null})
  expect(transcriptGrade('COMPLETED',91,null)).toEqual({status:'historical',score:91})
  expect(transcriptGrade('COMPLETED',0,null)).toEqual({status:'historical',score:0})
  for(const score of [NaN,Infinity,-1,101,undefined,'91' as unknown as number]){
    expect(transcriptGrade('ACTIVE',91,{score})).toEqual({status:'unavailable',score:null})
    expect(transcriptGrade('COMPLETED',91,{score})).toEqual({status:'unavailable',score:null})
  }
  for(const score of [NaN,Infinity,-1,101])expect(transcriptGrade('COMPLETED',score,null)).toEqual({status:'unavailable',score:null})
  expect(transcriptGrade('ACTIVE',91,{score:0})).toEqual({status:'recorded',score:0})
  expect(transcriptGrade('ACTIVE',91,{score:72})).toEqual({status:'recorded',score:72})
  const roundTrip=JSON.parse(JSON.stringify({programId:'p',title:'اختبار',status:'ACTIVE',gradeStatus:'unavailable',finalScore:null,gradebook:{score:NaN}}))
  expect(roundTrip.gradebook.score).toBeNull()
  expect(transcriptGradeFromRecord(roundTrip)).toEqual({status:'unavailable',score:null})
  expect(academicTranscriptToFacts({programs:[roundTrip]}).some(p=>p.outcome==='unavailable')).toBe(true)
  expect(academicTranscriptToFacts({programs:[roundTrip]}).map(p=>p.value).join(' ')).not.toContain('قيد الاكتمال')
  expect(transcriptGradeFromRecord({status:'ACTIVE',gradeStatus:'pending',finalScore:null,gradebook:{score:99}})).toEqual({status:'pending',score:null})
  expect(transcriptGradeFromRecord({status:'COMPLETED',gradeStatus:'historical',finalScore:0,gradebook:null})).toEqual({status:'historical',score:0})
  expect(transcriptGradeFromRecord({status:'ACTIVE',gradeStatus:'recorded',finalScore:0,gradebook:null})).toEqual({status:'recorded',score:0})
  expect(transcriptGradeFromRecord({status:'ACTIVE',gradeStatus:'recorded',finalScore:101})).toEqual({status:'unavailable',score:null})
  expect(transcriptGradeFromRecord({status:'ACTIVE',gradeStatus:'historical',finalScore:91})).toEqual({status:'unavailable',score:null})
  expect(transcriptGradeFromRecord({status:'ACTIVE',gradebook:{score:0}})).toEqual({status:'recorded',score:0})

  const incomplete=academicTranscriptToFacts({programs:[{programId:'p',title:'اختبار',status:'ACTIVE',finalScore:91,gradebook:{score:null},completedUnits:98,unitsCount:99}]})
  const answer=incomplete.map(p=>p.value).join(' ')
  expect(answer).toContain('قيد الاكتمال')
  expect(answer).not.toMatch(/91|98|99/)
  const unavailable=academicTranscriptToFacts({programs:[{programId:'p',title:'اختبار',status:'ACTIVE',finalScore:91}]})
  expect(unavailable.some(p=>p.outcome==='unavailable')).toBe(true)
  expect(unavailable.map(p=>p.value).join(' ')).not.toContain('91')
  expect(trainingPlanToFacts(null,'denied')[0].outcome).toBe('denied')
  expect(trainingPlanToFacts(null,'empty')[0].outcome).toBe('empty')
  expect(trainingPlanToFacts(null,'unavailable')[0].outcome).toBe('unavailable')
  const missingTraining=trainingPlanToFacts({title:'QA',progress:undefined,reading:undefined,unitsHref:undefined,assignmentsHref:undefined,examsHref:undefined,assignments:null,exams:[],passed:0})
  expect(missingTraining.filter(f=>f.outcome==='unavailable')).toHaveLength(3)
  expect(missingTraining.some(f=>f.value.includes('لا تظهر أنشطة متبقية'))).toBe(false)
  const empty=trainingPlanToFacts({title:'QA',progress:undefined,unitsHref:undefined,assignmentsHref:undefined,reading:[],assignments:[],exams:[],examsHref:'/dashboard/program/qa?section=exams',passed:0})
  expect(empty.some(f=>f.value.includes('لا تظهر أنشطة متبقية'))).toBe(true)

})

test('official transcript endpoint never reintroduces a stale active final score on incomplete or failed grade calculation',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let status='ACTIVE',calculation={score:null},failed=false
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'owner',name:'QA',email:'test@example.invalid',role:'STUDENT',emailVerifiedAt:new Date(),createdAt:new Date()})}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findMany:async()=>[]},
      enrollment:{findMany:async()=>[{id:'en',programId:'p',status,finalScore:91,completedUnits:'[]',createdAt:new Date(),program:{
        titleAr:'اختبار',titleEn:'QA',units:[],books:[],assignments:[],programExams:[],_count:{units:0}
      }}]},
      exam:{findMany:async()=>[]},programExam:{findMany:async()=>[]},programAssignment:{findMany:async()=>[]}
    }}))
    mock.module('@/lib/learning-material-policy',()=>({visibleStudyBooks:()=>({})}))
    mock.module('@/lib/final-grade',()=>({rawProgramAttemptScore:attempt=>attempt.score,calculateFinalGrade:async()=>{if(failed)throw Error('synthetic unavailable');return calculation}}))
    mock.module('@/lib/program-tracks',()=>({academicProfileFromRules:()=>({})}))
    const {GET}=await import('./src/app/api/transcript/route')
    const read=async()=>{const r=await GET({nextUrl:new URL('https://campus.invalid/api/transcript?programId=p')});assert.equal(r.status,200);return (await r.json()).programs[0]}
    let row=await read();assert.equal(row.finalScore,null);assert.equal(row.gradeStatus,'pending')
    failed=true;row=await read();assert.equal(row.finalScore,null);assert.equal(row.gradeStatus,'unavailable')
    status='COMPLETED';row=await read();assert.equal(row.finalScore,91);assert.equal(row.gradeStatus,'historical')
    status='ACTIVE';failed=false;calculation={score:0};row=await read();assert.equal(row.finalScore,0);assert.equal(row.gradeStatus,'recorded')
    calculation={score:NaN};row=await read();assert.equal(row.gradebook,null);assert.equal(row.finalScore,null);assert.equal(row.gradeStatus,'unavailable')
    const {transcriptGradeFromRecord}=await import('./src/lib/transcript-grade')
    assert.deepEqual(transcriptGradeFromRecord(row),{status:'unavailable',score:null})
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

test('PDF and JSON use the same programme admission and cannot fall back to another programme reference',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const queries=[],grades=[]
    const program=id=>({id,titleAr:'programme '+id,titleEn:id,units:[],books:[],assignments:[],programExams:[],_count:{units:0}})
    const rows=['a','b'].map(id=>({id:'en-'+id,programId:id,status:'ACTIVE',finalScore:88,createdAt:new Date(),completedUnits:'[]',program:program(id)}))
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'owner',name:'QA',email:'test@example.invalid',role:'STUDENT',emailVerifiedAt:new Date(),createdAt:new Date()})}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async q=>rows.filter(row=>q.where.userId==='owner'&&(!q.where.id||q.where.id===row.id)&&(!q.where.programId||q.where.programId===row.programId))},
      admissionApplication:{findMany:async q=>{queries.push(q.where);const id=q.where.programId??'b';return [{id:'ad-'+id,reference:'REF-'+id,status:'APPROVED',supervisor:{name:'SUP-'+id}}]}},
      exam:{findMany:async()=>[]},programExam:{findMany:async()=>[]},programAssignment:{findMany:async()=>[]},
      examAttempt:{findMany:async()=>[]},programExamAttempt:{findMany:async()=>[]},
    }}))
    mock.module('@/lib/learning-material-policy',()=>({visibleStudyBooks:()=>({})}))
    mock.module('@/lib/program-tracks',()=>({academicProfileFromRules:()=>({})}))
    mock.module('@/lib/final-grade',()=>({rawProgramAttemptScore:attempt=>attempt.score,calculateFinalGrade:async input=>{grades.push(input);return {score:input.admissionId==='ad-a'?0:93}}}))
    mock.module('@/lib/pdf/official',()=>({pdfDate:()=>'',pdfPercent:v=>String(v)+'%',pdfResponse:value=>Response.json(value),pdfSafeText:v=>String(v)}))
    mock.module('@/lib/transcript-pdf',()=>({buildTranscriptPdf:value=>value}))
    mock.module('@/lib/pdf-arabic',()=>({loadArabicCanvas:async()=>null}))
    const {GET:json}=await import('./src/app/api/transcript/route')
    const {GET:pdf}=await import('./src/app/api/pdf/transcript/route')
    const req=url=>({nextUrl:new URL('https://campus.invalid'+url)})
    for(const suffix of ['?enrollmentId=','?enrollmentId=en-a&enrollmentId=en-b','?enrollmentId=%2Fadmin']){
      const r=await pdf(req('/api/pdf/transcript'+suffix));assert.equal(r.status,400);assert.equal(queries.length,0)
    }
    const data=await (await json(req('/api/transcript?programId=a'))).json()
    const document=await (await pdf(req('/api/pdf/transcript?enrollmentId=en-a'))).json()
    assert.equal(data.student.reference,'REF-a');assert.equal(data.programs[0].finalScore,0)
    assert.equal(document.reference,'REF-a')
    assert.equal(document.sections[0].rows.find(row=>row.label==='المشرف الأكاديمي').value,'SUP-a')
    assert.equal(document.sections[1].rows.find(row=>row.label==='الدرجة النهائية').value,'0%')
    assert.doesNotMatch(JSON.stringify(document),/REF-b|SUP-b|programme b|93%/)
    assert.deepEqual(queries.map(q=>[q.userId,q.email,q.programId]),[['owner','test@example.invalid','a'],['owner','test@example.invalid','a']])
    assert.deepEqual(grades.map(g=>[g.programId,g.admissionId]),[['a','ad-a'],['a','ad-a']])
    queries.length=0;grades.length=0
    const all=await (await json(req('/api/transcript'))).json()
    const allPdf=await (await pdf(req('/api/pdf/transcript'))).json()
    assert.equal(all.student.reference,null);assert.equal(all.student.supervisor,null)
    assert.equal(allPdf.sections[0].rows.find(row=>row.label==='مرجع القبول').value,'—')
    assert.equal(allPdf.sections[0].rows.find(row=>row.label==='المشرف الأكاديمي').value,'—')
    assert.deepEqual(all.programs.map(p=>[p.programId,p.admissionReference,p.supervisor,p.finalScore]),[['a','REF-a','SUP-a',0],['b','REF-b','SUP-b',93]])
    assert.deepEqual(allPdf.sections.slice(1,3).map(section=>[section.rows.find(r=>r.label==='مرجع قبول البرنامج').value,section.rows.find(r=>r.label==='مشرف البرنامج').value,section.rows.find(r=>r.label==='الدرجة النهائية').value]),[['REF-a','SUP-a','0%'],['REF-b','SUP-b','93%']])
    assert.deepEqual(queries.map(q=>[q.userId,q.email,q.programId]),[['owner','test@example.invalid','a'],['owner','test@example.invalid','b'],['owner','test@example.invalid','a'],['owner','test@example.invalid','b']])
    assert.deepEqual(grades.map(g=>[g.programId,g.admissionId]),[['a','ad-a'],['b','ad-b'],['a','ad-a'],['b','ad-b']])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})
