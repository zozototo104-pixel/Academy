import { expect, test } from 'bun:test'

// Same isolated, scripted-provider pattern as empty-study-supervision-training.test.ts.
// The assignment reader, projector, ordered route, scope verification and fact
// composition are real. Only the portal row source and student enrollment are fixtures.
for (const scenario of ['progress', 'range_typed', 'range_omitted']) {
  test('actual campus POST: complete bound projection and independent official action (' + scenario + ')', () => {
    const child = Bun.spawnSync([process.execPath, '-e', String.raw`
      import {mock} from 'bun:test'
      import assert from 'node:assert/strict'
      const scenario=process.env.SCENARIO
      const study=scenario==='progress'
      const user={id:'fixture-owner',role:'STUDENT',status:'ACTIVE',email:'fixture@example.invalid',emailVerifiedAt:new Date()}
      const programId='p-a'
      const title='التدريب والقيادة'
      const programs=[
        {id:programId,title,state:'active',study:true,supervisor:null},
        {id:'p-b',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null},
      ]
      const binding={actorId:user.id,role:user.role,publicProgramIds:[],
        enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e-'+p.id})),
        admissions:programs.map(p=>({programId:p.id,admissionId:'a-'+p.id})),certificates:[]}
      let unexpected=0,understanding=0,composition=0,studyReads=0,studyChecks=0,assignmentReads=0,enrollmentReads=0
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
      mock.module('@/lib/db',()=>({db:readonly({enrollment:readonly({findFirst:async({where})=>{
        enrollmentReads++
        assert.equal(where.userId,user.id)
        assert.equal(where.programId,programId)
        assert.deepEqual(where.id,{in:['e-p-a']})
        return {id:'e-p-a'}
      }})})}))
      const studyRows=[{programTitle:'QA private study A',studyState:'CURRENT',progress:{completed:1,total:7,percent:14}}]
      const checkStudy=(target,includeUnits,scope)=>{
        assert.equal(target,programId)
        assert.equal(includeUnits,false)
        assert.equal(scope.actorId,user.id)
        assert.equal(scope.programId,programId)
        assert.deepEqual(scope.enrollmentIds,['e-p-a'])
      }
      mock.module('@/lib/campus-study-facts',()=>({
        readCampusStudyFacts:async(target,includeUnits,scope)=>{
          checkStudy(target,includeUnits,scope);studyReads++
          return {status:'ok',scope:'program',truncated:false,programs:studyRows}
        },
        verifyCampusStudyFacts:async(snapshot,target,includeUnits,scope)=>{
          checkStudy(target,includeUnits,scope);studyChecks++
          return snapshot===JSON.stringify(studyRows)?'ok':'changed'
        },
      }))
      const toRow=(name,dueAt,visible=true)=>({programId,programTitle:'QA private assignment A',title:name,semester:1,
        promptVisible:visible,dueAt:new Date(dueAt),opensAt:null,submission:visible?null:{status:'SUBMITTED'}})
      // Nearest is deliberately after the first 20 source rows. The real
      // reader must project the full authorized list before its presentation cap.
      const rows=[
        ...Array.from({length:21},(_,n)=>toRow('QA later assignment '+n,'2027-01-23T12:00:00Z')),
        toRow('QA hidden assignment','2027-01-08T12:00:00Z',false),
        toRow('QA nearest assignment','2027-01-11T14:36:00Z'),
      ]
      const initialRows=JSON.stringify(rows)
      mock.module('@/lib/student-assignments',()=>({studentAssignments:async(actor,target,options)=>{
        assignmentReads++
        assert.equal(actor.id,user.id)
        assert.equal(target,programId)
        assert.deepEqual(options,{submissionStatusOnly:true,enrollmentIds:['e-p-a']})
        return rows
      }}))
      const read=study
        ?'كم عدد الوحدات المكتملة والمتبقية ونسبة تقدمي في برنامج التدريب والقيادة'
        :'ما مواعيد تسليم واجباتي من 1 إلى 7 يناير 2027 في برنامج التدريب والقيادة مع أقرب موعد بعد النطاق عند خلوه'
      const open=study?'افتح وحدات برنامج التدريب والقيادة':'افتح واجبات برنامج التدريب والقيادة'
      const question=read+'، و'+open+'؟'
      const answerDecision={index:1,text:read,polarity:'positive',owner:'self',scope:'programme',
        service:study?'program.progress':'assignments.list',
        ...(study?{parameters:{programmeRef:'named'}}:scenario==='range_typed'
          ?{parameters:{focus:'due_range',state:'all',fromDay:'2027-01-01',toDay:'2027-01-07',nearestAfter:true,programmeRef:'named'}}:{})}
      const actionDecision={index:1,text:open,polarity:'positive',owner:'self',scope:'programme',
        action:{kind:study?'open_units':'open_assignments',programmeRef:'named'}}
      mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
        if(opts.system.includes('عقل فهم واحد')){
          understanding++
          const input=JSON.parse(opts.history[0].text)
          assert.equal(input.question,question)
          if(scenario==='range_omitted')assert.equal(Object.hasOwn(answerDecision,'parameters'),false)
          return JSON.stringify({mode:'tools',decisions:[answerDecision,actionDecision]})
        }
        composition++
        // Private official record values are not shipped to the composer.
        assert.doesNotMatch(opts.history[0].text,/QA private study A|QA private assignment A|QA nearest assignment|QA later assignment|QA hidden assignment/)
        const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
        return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
      }}))
      const {POST}=await import('./src/app/api/campus/talk/route')
      const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({desk:'reception',programId,question})}))
      const body=await response.json(), diagnostic=JSON.stringify(body)
      assert.equal(response.status,200,diagnostic)
      assert.equal(body.source,'ai',diagnostic)
      assert.deepEqual(body.parts.map(p=>p.outcome),['answer','confirmation_required'],diagnostic)
      assert.equal(understanding,1)
      assert.equal(composition,1)
      assert.equal(unexpected,0)
      const href='/dashboard/program/p-a?section='+(study?'units':'assignments')
      assert.ok(body.parts[1].actions.some(a=>a.href===href),diagnostic)
      assert.ok(body.parts.every(p=>(p.actions??[]).every(a=>a.href===href)),diagnostic)
      if(study){
        assert.match(body.parts[0].answer,/أكملت 1 من 7 وحدة \(14٪\)/)
        assert.match(body.parts[0].answer,/عدد الوحدات المتبقية في المنهج نفسه: 6/)
        assert.doesNotMatch(body.parts[0].answer,/QA other visible title/)
        assert.equal(studyReads,1);assert.equal(studyChecks,2)
        assert.equal(assignmentReads,0);assert.equal(enrollmentReads,0)
      }else{
        assert.match(body.parts[0].answer,/لا تظهر مواعيد مطابقة في البيانات المرئية/)
        assert.match(body.parts[0].answer,/أقرب موعد ظاهر بعد هذا النطاق، وليس حكمًا على السجل كله/)
        assert.match(body.parts[0].answer,/QA nearest assignment/)
        // Do not depend on locale-specific ASCII versus Arabic digits.
        const date=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'}).format(new Date('2027-01-11T14:36:00Z'))
        assert.ok(body.parts[0].answer.includes(date),diagnostic)
        assert.doesNotMatch(body.parts[0].answer,/QA later assignment|QA hidden assignment/)
        assert.equal(assignmentReads,3);assert.equal(enrollmentReads,3)
        assert.equal(studyReads,0);assert.equal(studyChecks,0)
      }
      assert.equal(JSON.stringify(rows),initialRows)
    `], { cwd: process.cwd(), env: { PATH: process.env.PATH, NODE_ENV: 'test', SCENARIO: scenario }, stderr: 'pipe' })
    expect({ exit: child.exitCode, error: child.stderr.toString() }).toEqual({ exit: 0, error: '' })
  })
}
