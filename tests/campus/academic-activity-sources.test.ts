import {expect,test} from 'bun:test'

test('training and transcript reuse the official selected programme sources without assigning new grades',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const programs=[{id:'p1',title:'برنامج قيادي',state:'active',study:true},{id:'p2',title:'برنامج منتظر',state:'waiting'}]
    let role='STUDENT',studyReads=[],transcriptReads=[],calls=0,catalogReads=0
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_r,q)=>({context:{role,name:role==='GUEST'?null:'QA',programs:role==='GUEST'?[]:programs,cards:[]},reply:{desk:q.desk,intent:'unknown',answer:'',actions:[]}})}))
    mock.module('@/lib/campus-study-plan',()=>({readCampusStudyPlan:async id=>{studyReads.push(id);return id==='p1'?{title:'برنامج قيادي',progress:'أكملت 2 وحدات',reading:[{title:'مادة مصرح بها',href:'/unit/unit-private'}],assignments:['واجب مخصص'],exams:['امتحان رسمي متاح']}:null}}))
    mock.module('@/app/api/transcript/route',()=>({GET:async req=>{transcriptReads.push(req.nextUrl.searchParams.get('programId'));return Response.json({student:{email:'private@example.invalid',name:'SECRET PERSON'},programs:[{programId:'p1',title:'برنامج قيادي',status:'ACTIVE',gradebook:{score:74},completedUnits:2,unitsCount:8},{programId:'p2',title:'برنامج منتظر',status:'ACTIVE',finalScore:99}]})}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>{catalogReads++;return ''},buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++;assert.doesNotMatch(JSON.stringify(opts),/private@example|SECRET PERSON|unit-private|مادة مصرح بها|واجب مخصص|74/)
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من السجل '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,programId='p1')=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'academic-supervisor',question,programId})}));assert.equal(res.status,200);return res.json()}
    const training=await ask('شو أنشطة التدريب في برنامجي؟')
    assert.equal(training.source,'ai');assert.deepEqual(studyReads,['p1']);assert.equal(transcriptReads.length,0)
    assert.match(training.answer,/مادة مصرح بها/);assert.match(training.answer,/واجب مخصص/);assert.match(training.answer,/لا يبدأ محاولة/)
    const wait=await ask('شو أنشطة التدريب في برنامجي؟','p2')
    assert.equal(wait.outcome,'denied');assert.doesNotMatch(wait.answer,/مادة مصرح بها/)
    const record=await ask('شو سجلي الأكاديمي؟')
    assert.equal(record.source,'ai');assert.deepEqual(transcriptReads,['p1']);assert.match(record.answer,/74٪/);assert.doesNotMatch(record.answer,/99|private@example|SECRET PERSON/)
    assert.ok(record.actions.some(a=>a.href==='/dashboard?tab=transcript'))
    const all=await ask('شو سجلي الأكاديمي؟',null)
    assert.equal(all.source,'ai');assert.deepEqual(transcriptReads,['p1','p1','p2']);assert.match(all.answer,/74٪/);assert.match(all.answer,/99٪/)
    role='GUEST';calls=0
    const visitor=await ask('شو سجلي الأكاديمي؟',null)
    assert.equal(visitor.outcome,'denied');assert.equal(calls,0);assert.equal(transcriptReads.length,3);assert.equal(catalogReads,0,'personal sources must not import the public catalogue')
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

test('official transcript source applies the same owner lock with an optional programme scope; study plan respects activity state',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const queries=[];let active=true
    mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'owner',name:'QA',email:'private@example.invalid',role:'STUDENT',emailVerifiedAt:new Date(),createdAt:new Date()})}))
    mock.module('@/lib/db',()=>({db:{admissionApplication:{findFirst:async q=>{queries.push(q.where);return null}},enrollment:{findMany:async q=>{queries.push(q.where);return []}}}}))
    mock.module('@/lib/learning-material-policy',()=>({visibleStudyBooks:()=>({})}))
    mock.module('@/lib/final-grade',()=>({calculateFinalGrade:async()=>null}))
    mock.module('@/lib/program-tracks',()=>({academicProfileFromRules:()=>({})}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async(...args)=>{
      assert.deepEqual(args,['p',true,true,'',true]);return {role:'STUDENT',programs:[{id:'p',title:'برنامج',state:active?'active':'waiting',study:active}],cards:[]}
    }}))
    const {GET}=await import('./src/app/api/transcript/route')
    const req={nextUrl:new URL('https://campus.invalid/api/transcript?programId=p')}
    let r=await GET(req);assert.equal(r.status,200);assert.deepEqual(queries,[{userId:'owner',email:'private@example.invalid',programId:'p',status:{not:'REJECTED'}},{userId:'owner',programId:'p'}]);queries.length=0
    r=await GET();assert.equal(r.status,200);assert.deepEqual(queries,[{userId:'owner',status:{not:'REJECTED'}},{userId:'owner'}])
    const {readCampusStudyPlan}=await import('./src/lib/campus-study-plan')
    assert.equal((await readCampusStudyPlan('p')).title,'برنامج');active=false;assert.equal(await readCampusStudyPlan('p'),null)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})
