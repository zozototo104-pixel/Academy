import {expect,test} from 'bun:test'

test('actual talk route reads zero academic records for identity and projected owned records for programmes and waiting duration',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const actor={id:'qa-owner',name:'QA PRIVATE NAME',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
    let focus='identity',reads=[]
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response,after:()=>{}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{throw Error('broad reader must not run')}}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where,select})=>{
        assert.notEqual(focus,'identity','identity must not query enrollments')
        assert.equal(where.userId,actor.id)
        const keys=Object.keys(select).sort();assert.deepEqual(keys,select.status?['id','program','programId','status']:['id','program','programId'])
        assert.deepEqual(select.program,{select:{titleAr:true}})
        reads.push(['enrollment',where.programId??null,!!select.status])
        const rows=[{id:'ea',programId:'a',status:'WAITING_HUMAN_COHORT',program:{titleAr:'برنامج اختبار ألف'}},{id:'eb',programId:'b',status:'CERTIFIED',program:{titleAr:'برنامج اختبار باء'}}]
        return rows.filter(row=>!where.programId||row.programId===where.programId)
      }},
      admissionApplication:{findMany:async({where,select})=>{
        assert.notEqual(focus,'identity','identity must not query admissions')
        assert.equal(where.userId,actor.id);assert.equal(where.email,actor.email)
        const keys=Object.keys(select).sort();assert.deepEqual(keys,select.status?['id','learningWaitingRegistration','program','programId','status','studyModeChoice']:['id','program','programId'])
        reads.push(['admission',where.programId??null,!!select.status]);return []
      }},
    }}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد'))return JSON.stringify({mode:'tools',decisions:[{index:1,polarity:'positive',owner:'self',service:'account.context',scope:focus==='waiting_duration'?'programme':'account',parameters:focus==='waiting_duration'?{focus,programmeRef:'named'}:{focus}}]})
      const payload=opts.history[0].text;assert.doesNotMatch(payload,/QA PRIVATE NAME|owner@example.test|برنامج اختبار ألف|برنامج اختبار باء/)
      const frames=[...payload.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(question){const response=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question,programId:'a'})}));assert.equal(response.status,200);return response.json()}
    const identity=await ask('شو نوع حسابي؟');assert.equal(identity.outcome,'answer');assert.match(identity.answer,/طالب/);assert.deepEqual(reads,[])
    focus='programs';const programmes=await ask('شو أسماء كل برامجي؟');assert.equal(programmes.outcome,'answer');assert.match(programmes.answer,/برنامج اختبار ألف/);assert.match(programmes.answer,/برنامج اختبار باء/);assert.doesNotMatch(programmes.answer,/خريج|انتظار/)
    assert.equal(reads.length,8);assert.ok(reads.every(row=>row[1]===null&&row[2]===false))
    reads=[];focus='waiting_duration';const waiting=await ask('هل فترة الانتظار من مدة الدراسة في برنامج اختبار ألف؟');assert.equal(waiting.outcome,'answer',JSON.stringify({waiting,reads}));assert.match(waiting.answer,/برنامج اختبار ألف/);assert.match(waiting.answer,/لا تُحتسب فترة الانتظار/);assert.doesNotMatch(waiting.answer,/برنامج اختبار باء/)
    assert.equal(reads.length,8);assert.deepEqual(reads.slice(0,2),[['enrollment',null,false],['admission',null,false]]);assert.ok(reads.slice(2).every(row=>row[1]==='a'&&row[2]===true))
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
