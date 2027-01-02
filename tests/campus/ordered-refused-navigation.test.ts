import {expect,test} from 'bun:test'

// Isolate Bun module mocks from the rest of the campus suite.
test('ordered POST keeps the official read and honours only the refused destination',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  const user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  globalThis.fetch=async()=>{throw Error('unexpected network')}
  const context={name:'PRIVATE NAME',role:'STUDENT',cards:[],programs:[
    {id:'p-a',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null},
    {id:'p-b',title:'التدريب والقيادة',state:'active',study:true,supervisor:null}],grantStatus:'verified'}
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'},{programId:'p-b',enrollmentId:'e-b'}],admissions:[{programId:'p-a',admissionId:'a-a'},{programId:'p-b',admissionId:'a-b'}],certificates:[{programId:'p-a',certificateId:'cert-a'},{programId:'p-b',certificateId:'cert-b'}]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(session,services)=>{assert.ok(session?.id);assert.ok(services.length>0);return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
  mock.module('@/lib/campus-access',()=>({accessUser:async()=>user,libraryAllowedForUser:async()=>true}))
  const reads=[]
  function record(p,scope,name){
    assert.ok(['p-a','p-b'].includes(p));assert.deepEqual(scope.enrollmentIds,[p==='p-a'?'e-a':'e-b'])
    reads.push(name)
  }
  mock.module('@/lib/campus-assignment-facts',()=>({
    readCampusAssignmentFacts:async(p,scope)=>{
      record(p,scope,'assignments.list')
      return {status:'ok',assignments:[{title:'تطبيق تجريبي',programTitle:p==='p-a'?'إدارة المشاريع والقيادة':'التدريب والقيادة',semester:1,submissionStatus:'SUBMITTED'}],truncated:false}
    },verifyCampusAssignmentFacts:async()=> 'ok',
  }))
  mock.module('@/lib/campus-lecture-facts',()=>({
    readCampusLectureFacts:async(p,scope)=>{
      record(p,scope,'lectures.schedule')
      return {status:'ok',sessions:[{title:'جلسة تجريبية',programTitle:'إدارة المشاريع والقيادة',lecturerName:'محاضر',startsAt:'2030-02-01T12:00:00Z',endsAt:'2030-02-01T13:00:00Z',status:'SCHEDULED'}],truncated:false}
    },verifyCampusLectureFacts:async()=> 'ok',
  }))
  let decisions
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد'))
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({selectedProgrammePresent:true,decisions})
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const assignment=['كم واجب عليّ','assignments.list','تطبيق تجريبي','section=assignments']
  const lecture=['شو موعد محاضرتي','lectures.schedule','جلسة تجريبية','tab=lectures']
  const noAssignments=['لا تفتح الواجبات','assignments.list']
  const noOtherProgram=['لا تفتح واجبات برنامج التدريب والقيادة','assignments.list']
  const assignmentB=['كم واجب عليّ في برنامج التدريب والقيادة','assignments.list','تطبيق تجريبي','section=assignments','p-b']
  const noLectures=['لا تفتح المحاضرات','lectures.schedule']
  const failures=[],baseline=new Map()
  for(const [clauses,expected] of [
    [[assignment],[true]],
    [[assignmentB],[true]],
    [[lecture],[true]],
    [[assignment,lecture],[true,true]],
    [[assignment,noAssignments],[false]],
    [[assignment,noLectures],[true]],
    [[assignment,noOtherProgram],[true]],
    [[assignmentB,noOtherProgram],[false]],
    [[assignment,assignmentB,noOtherProgram],[true,false]],
    [[assignmentB,['لا تفتح واجبات البرنامج الحالي','assignments.list']],[true]],
    [[assignment,['لا تفتح أي صفحة','assignments.list']],[false]],
    [[assignment,['لا تحولني إلى صفحة الواجبات','assignments.list']],[false]],
    [[assignment,['بدون فتح صفحة الواجبات','assignments.list']],[false]],
    [[assignment,['ما تودينيش لصفحة الواجبات','assignments.list']],[false]],
    [[assignment,['بلاش تفتحلي صفحة الواجبات','assignments.list']],[false]],
    [[assignment,['لا تعرض أسماء الواجبات','assignments.list']],[true]],
    [[noAssignments,assignment],[false]],
    [[assignment,['لا تفتح الواجبات','lectures.schedule']],[false]],
    [[assignment,['لا تفتح المحاضرات','assignments.list']],[true]],
    [[noAssignments,lecture],[true]],
    [[lecture,noLectures],[false]],
    [[assignment,lecture,noAssignments],[false,true]],
  ]){
    reads.length=0
    decisions=clauses.map(([text,service,marker])=>({index:1,text,service,owner:'self',polarity:marker?'positive':'negative',confidence:0.98}))
    const question=clauses.map(c=>c[0]).join('؟ ')
    const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',programId:'p-a',question})}))
    const body=await response.json()
    try{
      assert.equal(response.status,200)
      const positives=clauses.filter(c=>c[2])
      assert.deepEqual(reads.slice().sort(),positives.map(c=>c[1]).sort())
      assert.equal(body.parts.length,expected.length)
      for(const [i,part] of body.parts.entries()){
        assert.equal(part.outcome,'answer')
        assert.ok(part.answer.includes(positives[i][2]))
        const service=positives[i][1]+':'+(positives[i][4]||'p-a')
        if(clauses.length===1)baseline.set(service,part.answer)
        else assert.equal(part.answer,baseline.get(service))
        assert.deepEqual(part.actions.map(a=>a.href),expected[i]?['/dashboard/program/'+(positives[i][4]||'p-a')+'?'+positives[i][3]]:[])
      }
      assert.deepEqual(body.actions,[])
    }catch(error){failures.push({question,body,reason:error.message})}
  }
  assert.deepEqual(failures,[],JSON.stringify(failures))
 `],{stdout:'pipe',stderr:'pipe'})
 expect(child.exitCode,child.stderr.toString()).toBe(0)
})
