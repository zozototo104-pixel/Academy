import { expect, test } from 'bun:test'

test('personal meeting invites keep account scope and advisor appointments require the current exact assignment', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    let allowed=true,failed=false,extra=false,invites=0,slots=0,inviteSpec,ownerSpec,slotSpec,gate
    const start=new Date('2099-02-10T12:00Z'), end=new Date('2099-02-10T13:00Z')
    const personal={meeting:{title:'Own invitation',status:'SCHEDULED',startsAt:start,endsAt:end}}
    const host={id:'private-host',status:'ACTIVE',role:'SUPERVISOR'}
    const app={id:'private-admission',programId:'p1',program:'Official programme',status:'THESIS',supervisionMode:'HUMAN',supervisor:host}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/campus-membership',()=>({meetingAllowed:async x=>{gate=x;return allowed}}))
    mock.module('@/lib/db',()=>({db:{
      adminMeetingInvite:{findMany:async spec=>{
        invites++;inviteSpec=spec
        if(failed)throw Error('PRIVATE DIAGNOSTIC')
        return extra?Array.from({length:13},()=>personal):[personal,{meeting:{...personal.meeting,status:'CANCELLED'}}]
      }},
      admissionApplication:{findMany:async spec=>{
        ownerSpec=spec
        return spec.where.programId==='p2'?[]:[app,{...app,id:'private-old'}]
      }},
      campusOfficeLine:{findMany:async spec=>{
        slots++;slotSpec=spec
        return [
          {reference:app.id,host:host.id,appointment:start,booking:'requested'},
          {reference:app.id,host:host.id,appointment:start,booking:'confirmed'},
          {reference:'private-old',host:host.id,appointment:start,booking:'confirmed'},
          {reference:app.id,host:'private-old-host',appointment:start,booking:'confirmed'},
        ]
      }},
    }}))
    const {readCampusMeetingFacts}=await import('./src/lib/campus-meeting-facts.ts')
    const mixed=await readCampusMeetingFacts('p1')
    assert.equal(mixed.status,'ok')
    assert.equal(mixed.personal.meetings.length,1)
    assert.deepEqual(mixed.advisor.appointments.map(x=>x.state),['requested','confirmed'])
    assert.equal(inviteSpec.where.claimedByUserId,'student-a')
    assert.equal(inviteSpec.where.revokedAt,null)
    assert.deepEqual(Object.keys(inviteSpec.select.meeting.select).sort(),['endsAt','startsAt','status','title'])
    assert.deepEqual(ownerSpec.where,{userId:'student-a',email:'a@example.test',programId:'p1'})
    assert.deepEqual(slotSpec.where.OR,[{reference:'private-admission',host:'private-host'}])
    assert.deepEqual(gate,{userId:'student-a',programId:'p1',supervisorId:'private-host'})
    assert.doesNotMatch(JSON.stringify(mixed),/private-[a-z]+|student-a|joinOpen|token/)
    assert.equal((await readCampusMeetingFacts('p2')).personal.meetings[0].title,'Own invitation')
    const prev=invites
    allowed=false
    const advisor=await readCampusMeetingFacts('p1','advisor')
    assert.equal(invites,prev)
    assert.equal(advisor.personal,undefined)
    assert.deepEqual(advisor.advisor.appointments,[])
    const before=slots
    actor={...actor,role:'VISITOR',emailVerifiedAt:null}
    assert.equal((await readCampusMeetingFacts('p2')).advisor,undefined)
    assert.equal(slots,before)
    assert.deepEqual(await readCampusMeetingFacts('p1','advisor'),{status:'not_accessible'})
    extra=true
    assert.equal((await readCampusMeetingFacts('p2','personal')).personal.truncated,true)
    failed=true
    assert.deepEqual(await readCampusMeetingFacts(),{status:'unavailable'})
    actor={...actor,status:'DISABLED'}
    assert.deepEqual(await readCampusMeetingFacts(),{status:'not_accessible'})
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
