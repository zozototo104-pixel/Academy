import { expect, test } from 'bun:test'

test('campus lecture facts follow the official owner and cohort audience, and never read meeting entry', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    let active=['p1','p2'], lookup, capturedIds, spec, off=false, pilotOff=false, failed=false, count=0, extra=false
    const start=new Date('2099-02-20T12:00Z')
    const end=new Date('2099-02-20T13:00Z')
    const base={title:'Course lecture',startsAt:start,endsAt:end,status:'SCHEDULED',
      series:{program:{titleAr:'Own programme'},supervisor:{name:'Series lecturer'}},meetingPasscode:'PRIVATE PASSCODE',meetingUrl:'PRIVATE LINK'}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/lectures/config',()=>({isLecturesEnabled:()=>!off,isLecturesEnabledForProgram:()=>!off&&!pilotOff}))
    mock.module('@/lib/lectures/access',()=>({getActiveLectureProgramIds:async (id,_archive,_live,ids)=>{
      lookup=id;capturedIds=ids;assert.equal(_archive,false);assert.equal(_live,true)
      if(failed)throw Error('PRIVATE DIAGNOSTIC')
      return active
    }}))
    mock.module('@/lib/db',()=>({db:{lectureSession:{findMany:async x=>{
      count++;spec=x
      return extra?Array.from({length:13},()=>base):[
        base,{...base,status:'LIVE',lecturer:{name:'Session lecturer'}},
        {...base,status:'CANCELLED'}, {...base,endsAt:start},
      ]
    }}}}))
    const {readCampusLectureFacts,readCampusLectureAccess,campusLectureLinkBlock}=await import('./src/lib/campus-lecture-facts.ts')
    const result=await readCampusLectureFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.equal(lookup,'student-a')
    assert.deepEqual(spec.where.status,{in:['SCHEDULED','LIVE']})
    assert.deepEqual(spec.where.series,{
      programId:{in:['p1']},OR:[{cohortId:null},{programId:'p1',cohort:{is:{
        programId:'p1',status:'SCHEDULE_APPROVED',activatedAt:{not:null},
        members:{some:{releasedAt:null,enrollment:{userId:'student-a',programId:'p1'}}},
      }}}],
    })
    assert.deepEqual(Object.keys(spec.select).sort(),['endsAt','lecturer','series','startsAt','status','title'])
    assert.equal(result.sessions[0].lecturerName,'Series lecturer')
    assert.equal(result.sessions[1].lecturerName,'Session lecturer')
    assert.deepEqual(result.sessions.map(x=>x.status),['SCHEDULED','LIVE'])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|student-a/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:[],enrollmentIds:['e-p1']}
    const priorCount=count
    assert.deepEqual(await readCampusLectureAccess('p1',scope),{status:'ok',actorId:'student-a',programIds:['p1']})
    assert.equal(count,priorCount,'explicit link check must not read the schedule')
    assert.equal(campusLectureLinkBlock('ok'),undefined)
    assert.equal(campusLectureLinkBlock('not_accessible').outcome,'denied')
    assert.equal(campusLectureLinkBlock('unavailable').outcome,'unavailable')
    assert.match(campusLectureLinkBlock('disabled').reason,/غير مفعّلة/)
    pilotOff=true
    assert.deepEqual(await readCampusLectureAccess('p1',scope),{status:'disabled'})
    assert.equal(count,priorCount)
    pilotOff=false
    const scoped=await readCampusLectureFacts('p1',scope)
    assert.equal(scoped.status,'ok')
    assert.deepEqual(capturedIds,['e-p1'])
    assert.deepEqual(spec.where.series.program.is.enrollments.some.id.in,['e-p1'])
    assert.deepEqual(spec.where.series.OR[1].cohort.is.members.some.enrollment.id.in,['e-p1'])
    assert.deepEqual(await readCampusLectureFacts('p1',{...scope,enrollmentIds:[]}),{status:'not_accessible'})
    assert.deepEqual(await readCampusLectureFacts('p3'),{status:'not_accessible'})
    extra=true
    const capped=await readCampusLectureFacts()
    assert.equal(capped.sessions.length,12)
    assert.equal(capped.truncated,true)
    active=[]
    assert.deepEqual(await readCampusLectureFacts(),{status:'not_accessible'})
    failed=true
    assert.deepEqual(await readCampusLectureFacts(),{status:'unavailable'})
    off=true
    assert.deepEqual(await readCampusLectureFacts(),{status:'disabled'})
    const before=count
    actor={...actor,role:'SUPERVISOR'}
    assert.deepEqual(await readCampusLectureFacts(),{status:'not_accessible'})
    assert.equal(count,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
