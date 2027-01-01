import { expect, test } from 'bun:test'

// Actual ordered POST, lecture reader and canonical live-mode entitlement.
// Only the authenticated synthetic session and database reads are scripted.
for (const scenario of ['self_study', 'eligible_empty', 'legacy_empty', 'eligible_nonempty', 'disabled', 'pilot_disabled', 'lookup_failure', 'revoked_during_composition']) {
  test('exact lecture action and schedule obey current board eligibility (' + scenario + ')', () => {
    const child = Bun.spawnSync([process.execPath, '-e', String.raw`
      import {mock} from 'bun:test'
      import assert from 'node:assert/strict'
      const scenario=process.env.SCENARIO
      const user={id:'fixture-owner',role:'STUDENT',status:'ACTIVE',email:'fixture@example.invalid',emailVerifiedAt:new Date()}
      const programId='p-a',title='القيادة الإدارية'
      let studyMode=scenario==='self_study'?'AI_SELF_STUDY':scenario==='legacy_empty'?null:'HUMAN_LECTURER'
      const programs=[{id:programId,title,state:'active',study:true,studyMode,supervisor:null}]
      const binding={actorId:user.id,role:user.role,publicProgramIds:[],
        enrolled:[{programId,enrollmentId:'e-p-a'}],admissions:[{programId,admissionId:'a-p-a'}],certificates:[]}
      let unexpected=0,understanding=0,composition=0,eligibilityReads=0,scheduleReads=0
      const stop=()=>{unexpected++;throw Error('unexpected external access or mutation')}
      const readonly=obj=>new Proxy(obj,{get(target,key){return Object.hasOwn(target,key)?target[key]:stop()}})
      globalThis.fetch=stop
      mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
      mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
      mock.module('@/lib/campus-access',()=>({accessUser:async()=>user,libraryAllowedForUser:async()=>true}))
      mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
      mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
      mock.module('@/lib/supervisor-records',()=>({supervisorRecords:stop}))
      mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({context:{role:user.role,programs,cards:[],name:null,grantStatus:'verified'},binding,minimalBinding:true})}))
      const startsAt=new Date(Date.now()+3*86400000),endsAt=new Date(startsAt.getTime()+3600000)
      const sessions=[{title:'QA lecture title',startsAt,endsAt,status:'SCHEDULED',series:{program:{titleAr:title},supervisor:{name:'QA lecturer'}},lecturer:null}]
      mock.module('@/lib/db',()=>({db:readonly({
        enrollment:readonly({findMany:async({where})=>{
          eligibilityReads++
          assert.equal(where.userId,user.id)
          assert.deepEqual(where.id,{in:['e-p-a']})
          assert.equal(where.status,'ACTIVE')
          if(scenario==='lookup_failure')throw Error('fixture eligibility lookup failure')
          return [{id:'e-p-a',userId:user.id,programId,status:'ACTIVE',studyMode,academicStartedAt:new Date(),
            createdAt:new Date(),extensionDays:0,program:{maxStudyDays:null,category:'DIPLOMA'}}]
        }}),
        lectureSession:readonly({findMany:async({where})=>{
          scheduleReads++
          assert.deepEqual(where.series.programId,{in:[programId]})
          return ['eligible_nonempty','revoked_during_composition'].includes(scenario)?sessions:[]
        }})
      })}))
      const read='ما موعد محاضرتي في برنامج القيادة الإدارية'
      const open='افتح محاضرات برنامج القيادة الإدارية'
      const question=read+'، و'+open+'؟'
      mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
        if(opts.system.includes('عقل فهم واحد')){
          understanding++
          assert.equal(JSON.parse(opts.history[0].text).question,question)
          return JSON.stringify({mode:'tools',decisions:[
            {index:1,text:read,polarity:'positive',owner:'self',scope:'programme',service:'lectures.schedule'},
            {index:1,text:open,polarity:'positive',owner:'self',scope:'programme',action:{kind:'open_lectures',programmeRef:'named'}},
          ]})
        }
        composition++
        if(scenario==='revoked_during_composition')studyMode='AI_SELF_STUDY'
        assert.doesNotMatch(opts.history[0].text,/QA lecture title|QA lecturer/)
        const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
        return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
      }}))
      const {POST}=await import('./src/app/api/campus/talk/route')
      const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({desk:'reception',programId,question})}))
      const body=await response.json(),diagnostic=JSON.stringify(body)
      assert.equal(response.status,200,diagnostic)
      assert.equal(understanding,1)
      assert.equal(unexpected,0)
      const links=body.parts.flatMap(p=>p.actions??[]).map(a=>a.href)
      const href='/dashboard/program/p-a?tab=lectures'
      const eligibleEmpty=['eligible_empty','legacy_empty'].includes(scenario)
      if(eligibleEmpty||scenario==='eligible_nonempty'){
        assert.deepEqual(body.parts.map(p=>p.outcome),[eligibleEmpty?'empty':'answer','confirmation_required'],diagnostic)
        assert.ok(body.parts[1].actions.some(a=>a.href===href),diagnostic)
        assert.ok(links.every(link=>link===href),diagnostic)
        // Read snapshot and explicit action both recheck eligibility before
        // and after composition. Empty schedule is not a lookup failure.
        assert.equal(eligibilityReads,6,diagnostic)
        assert.equal(scheduleReads,3,diagnostic)
        if(eligibleEmpty){
          assert.match(body.parts[0].answer,/لا تظهر محاضرة قادمة/)
          assert.equal(composition,0)
        }else{
          assert.ok(body.parts[0].actions.some(a=>a.href===href),diagnostic)
          assert.match(body.parts[0].answer,/QA lecture title/)
          assert.equal(composition,1)
        }
      }else{
        assert.deepEqual(links,[],diagnostic)
        if(scenario==='disabled'||scenario==='pilot_disabled'){
          assert.deepEqual(body.parts.map(p=>p.outcome),['answer','denied'],diagnostic)
          assert.match(body.parts[0].answer,/غير مفعّلة/)
          assert.match(body.parts[1].answer,/غير مفعّلة/)
          assert.doesNotMatch(body.answer,/لا تظهر محاضرة/)
          assert.equal(eligibilityReads,0)
          assert.equal(scheduleReads,0)
        }else if(scenario==='lookup_failure'){
          assert.deepEqual(body.parts.map(p=>p.outcome),['unavailable','unavailable'],diagnostic)
          assert.equal(scheduleReads,0)
        }else{
          assert.deepEqual(body.parts.map(p=>p.outcome),['denied','denied'],diagnostic)
          assert.doesNotMatch(body.answer,/QA lecture title|لا تظهر محاضرة/)
          if(scenario==='self_study'){
            assert.match(body.parts[1].answer,/لا يظهر تسجيل نشط مؤهل/)
            assert.equal(scheduleReads,0)
          }else{
            assert.equal(composition,1)
            assert.equal(scheduleReads,2,'revocation blocks stale read and explicit link before final delivery')
          }
        }
      }
    `], {cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_ENV:'test',SCENARIO:scenario,
      LECTURES_ENABLED:scenario==='disabled'?'false':'true',LECTURES_PILOT_PROGRAM_IDS:scenario==='pilot_disabled'?'p-other':'p-a'},stderr:'pipe'})
    expect({exit:child.exitCode,error:child.stderr.toString()}).toEqual({exit:0,error:''})
  })
}
