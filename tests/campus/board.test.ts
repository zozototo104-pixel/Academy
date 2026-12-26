import {test,expect} from 'bun:test'
test('live classroom checks lecturer, audience, session time and privacy on every read and write',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import {NextRequest} from 'next/server'
    import assert from 'node:assert/strict'
    let locked=false
    let user=null, cohortId='a', closed=false, enrolled=true
    const schedule={status:'SCHEDULED',startsAt:new Date(0),endsAt:new Date(Date.now()+600000)}
    let scheduleWrites=0
    process.env.NEXTAUTH_SECRET='only-in-test'
    const blocks=new Set(),reports=[]
    const sent=new Set()
    const setting={createMany:async({data:[{key}]})=>{if(sent.has(key))return {count:0};sent.add(key);return {count:1}},findMany:async()=>[...blocks].map(key=>({key})),upsert:async({create})=>blocks.add(create.key)}
    const alerts=[],audits=[],mails=[]
    let failAlert=false
    mock.module('@/lib/mail',()=>({makeBasicEmailHtml:(t,b)=>t+b,sendMail:async m=>{mails.push(m);return {ok:true}}}))
    const humanHandoffRequest={create:async({data})=>{reports.push(data);return {id:'report-1',message:data.message}}}
    const stored=new Map()
    const seats=new Map()
    const attendance=new Set()
    const campusPresence={count:async()=>0,findUnique:async({where})=>seats.get(where.actor),
      findMany:async({where})=>[...seats.values()].filter(r=>r.room===where.room),
      deleteMany:async({where})=>{if(!where.updatedAt)seats.clear();return {count:1}},
      upsert:async({create})=>seats.set(create.actor,create)
    }
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/lectures/config',()=>({isExternalLectureZoomBlocked:()=>false,isLecturesEnabled:()=>true,isLecturesEnabledForProgram:id=>id==='p'}))
    mock.module('@/lib/lectures/access',()=>({getActiveLectureProgramIds:async()=>enrolled?['p']:[]}))
    mock.module('@/lib/lectures/cohort-audience',()=>({studentLectureAudience:(id,ids)=>({id,ids})}))
    mock.module('@/lib/progression',()=>({progressionGate:async()=>({open:!locked})}))
    mock.module('@/lib/db',()=>({db:{
      user:{findMany:async({where})=>{assert.deepEqual(where,{role:'ADMIN',status:'ACTIVE'});return [{id:'admin-1'},{id:'second'}]}},
      notification:{createMany:async({data})=>{if(failAlert)throw Error('alert unavailable');alerts.push(...data)}},
      emailLog:{create:async()=>({})},auditLog:{create:async({data})=>audits.push(data)},
      setting,campusPresence,$transaction:async f=>{
        const before={blocks:new Set(blocks),sent:new Set(sent),reports:reports.length,alerts:alerts.length,audits:audits.length}
        try{return await f({setting,humanHandoffRequest,campusPresence,
          user:{findMany:async({where})=>{assert.deepEqual(where,{role:'ADMIN',status:'ACTIVE'});return [{id:'admin-1'},{id:'second'}]}},
          notification:{createMany:async({data})=>{if(failAlert)throw Error('alert unavailable');alerts.push(...data)}},
          auditLog:{create:async({data})=>audits.push(data)},
          lectureSession:{updateMany:async()=>{scheduleWrites++;throw Error('unexpected schedule edit')}}})}
        catch(error){blocks.clear();before.blocks.forEach(key=>blocks.add(key));sent.clear();before.sent.forEach(key=>sent.add(key));
          reports.length=before.reports;alerts.length=before.alerts;audits.length=before.audits;throw error}
      },
      lectureAttendance:{
        findUnique:async()=>attendance.has(user.id)?{status:'PRESENT',confirmedAt:new Date()}:{status:'JOINED'},
        findMany:async({where})=>{
          assert.equal(where.status,'PRESENT');assert.equal(where.sessionId,'one');assert.equal(where.confirmedAt.not,null)
          return [...attendance].map(userId=>({userId,user:{name:'Real '+userId}}))
        }
      },
      unit:{findFirst:async()=>({semester:2,program:{category:'DIPLOMA'}})},
      enrollment:{findUnique:async()=>({id:'e'})},
      lectureSession:{updateMany:async()=>{scheduleWrites++;throw Error('unexpected schedule edit')},findMany:async({where})=>{
        if(!where.endsAt.gte||!where.startsAt.lte||closed||schedule.endsAt<where.endsAt.gte||schedule.startsAt>where.startsAt.lte)return []
        if(where.OR&&where.OR[0].lecturerId!=='teacher')return []
        if(where.series&&(!where.series.ids.includes('p')||where.series.id!==user.id))return []
        return [{id:'one',seriesId:'s',deliveryMode:'EXTERNAL_LINK',meetingUrl:'https://zoom.us/j/123',provider:'ZOOM',...schedule,series:{programId:'p',program:{titleAr:'Program'},cohortId,unitId:'u'},title:'live'}]
      }},
      campusBoardEntry:{
        findFirst:async({where})=>stored.get(where.slot),
        upsert:async({create})=>stored.set(create.slot,create),
        deleteMany:async({where})=>stored.delete(where.slot),
        findMany:async({where})=>[...stored.values()].filter(e=>e.audience===where.audience&&(!where.slot||where.slot.in.includes(e.slot)))
      }
    }}))
    const {GET,POST}=await import('./src/app/api/campus/board/route')
    const url='https://campus.invalid/api/campus/board?id=one'
    const read=()=>GET(new NextRequest(url))
    const send=(action,extra={},site='same-origin')=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':site,'content-type':'application/json'},body:JSON.stringify({action,text:'test',ink:['1,2 3,4'],...extra})}))
    const teacher={id:'teacher',role:'SUPERVISOR'}
    const student={id:'learner',role:'STUDENT',name:'Private',emailVerifiedAt:new Date()}
    assert.equal((await read()).status,403)
    user={...teacher,id:'other'}
    assert.equal((await send('publish')).status,403)
    user=teacher
    assert.equal((await send('publish',{},'cross-site')).status,403)
    assert.equal((await send('publish',{ink:['<svg>']})).status,403)
    assert.equal((await send('publish')).status,200)
    const {deriveEffectiveStatus,isJoinWindowOpen}=await import('./src/lib/lectures/student')
    const ending=schedule.endsAt.getTime()
    assert.equal((await send('start')).status,409)
    assert.equal(schedule.status,'SCHEDULED')
    assert.equal(deriveEffectiveStatus(schedule),'LIVE')
    const pulse=()=>send('pulse',{tab:'aaaaaaaaaaaaaaaa'})
    assert.equal((await pulse()).status,200)
    user=student
    const list=async program=> (await GET(new NextRequest('https://campus.invalid/api/campus/board?programId='+program))).json()
    assert.deepEqual((await list('other')).sessions,[])
    assert.equal((await GET(new NextRequest(url+'&programId=other'))).status,403)
    assert.equal((await POST(new NextRequest(url+'&programId=other',{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify({action:'raise'})}))).status,403)
    const current=(await list('p')).sessions[0]
    assert.equal(current.live,true)
    assert.equal(current.open,true)
    assert.equal(current.meetingUrl,undefined)
    const originalStart=schedule.startsAt
    schedule.startsAt=new Date(Date.now()+60000)
    const earlyListing=(await list('p')).sessions[0]
    assert.equal(earlyListing.live,false)
    assert.equal(earlyListing.open,true)
    schedule.startsAt=new Date(Date.now()+3600000)
    assert.deepEqual((await list('p')).sessions,[])
    schedule.startsAt=originalStart
    assert.equal((await send('end')).status,403)
    locked=true
    assert.equal((await list("p")).sessions[0].open,false)
    assert.equal((await pulse()).status,403)
    assert.equal((await read()).status,403)
    assert.equal((await send('raise')).status,403)
    locked=false
    assert.equal((await send('publish',{role:'ADMIN'})).status,403)
    assert.equal((await send('raise')).status,200)
    assert.equal((await (await read()).json()).raised,true)
    const own=await (await pulse()).json()
    assert.match(own.returnKey,/^[0-9a-f]{64}$/)
    assert.equal((await (await read()).json()).returnKey,own.returnKey)
    cohortId='reassigned'
    assert.notEqual((await (await read()).json()).returnKey,own.returnKey)
    cohortId='a'
    assert.equal(own.join,'embedded')
    assert.equal(own.attendance,'JOINED')
    assert.equal(own.live,true)
    assert.equal(own.people.find(p=>p.mine).signal,'hand')
    assert.equal(own.people.find(p=>p.mine).seat,1)
    assert.equal(own.people.some(p=>p.teacher),true)
    assert(!JSON.stringify(own).includes('zoom.us'))
    user={...student,id:'second'}
    const second=await (await send('pulse',{tab:'aaaaaaaaaaaaaaaa',preferred:17,returnKey:own.returnKey})).json()
    assert.notEqual(second.returnKey,own.returnKey)
    assert.equal(second.people.find(p=>p.mine).seat,2)
    assert(!JSON.stringify(second).includes('Private'))
    const view=await (await read()).json()
    assert.equal(view.raised,false)
    assert.equal(view.board.text,'test')
    assert.deepEqual(view.hands,[])
    const share=async(id,data={})=>{
      user={...student,id}
      const response=await send('pulse',{tab:id.padEnd(16,'x'),social:{key:'aaaaaaaabbbbbbbb',...data}})
      assert.equal(response.status,200)
      return response.json()
    }
    attendance.add('learner')
    const first=await share('learner')
    const a=first.people.find(p=>p.mine).peer.token
    assert(!JSON.stringify(await share('second')).includes('Real learner'))
    attendance.add('second')
    const secondPeer=await share('second',{target:a,link:'secondlink000000'})
    const b=secondPeer.people.find(p=>p.mine).peer.token
    assert.equal(secondPeer.people.find(p=>!p.mine&&p.seat===1).peer.name,'Real learner')
    assert.equal(secondPeer.contact,undefined)
    const pairA={target:b,link:'firstlink0000000'}
    const pairB={target:a,link:'secondlink000000'}
    const contact=(await share('learner',pairA)).contact
    assert(contact.id)
    const text={id:contact.id,lines:[{text:'only for pair',at:1}]}
    await share('learner',{...pairA,exchange:text})
    assert(!JSON.stringify([...seats.values()]).includes('only for pair'))
    assert.equal((await share('second',pairB)).contact.lines[0].text,'only for pair')
    assert.equal((await share('second',{...pairB,position:{x:5,z:4,page:0}})).contact,undefined)
    assert.equal((await share('second',{...pairB,position:{x:-4,z:0,page:1}})).contact,undefined)
    attendance.delete('learner')
    assert(!JSON.stringify(await share('second',pairB)).includes('Real learner'))
    attendance.clear()
    user=teacher
    const {hands}=await (await read()).json()
    assert.equal(hands[0].name,'Private')
    assert.equal((await send('resolve',{slot:hands[0].slot})).status,200)
    user=student
    assert.equal((await (await read()).json()).raised,false)
    attendance.add('learner');attendance.add('second')
    await share('learner',pairA)
    await share('second',pairB)
    const proof=secondPeer.people.find(p=>!p.mine&&p.seat===1).peer.reportProof
    assert(proof)
    assert.equal((await send('report',{target:proof+'x'})).status,403)
    assert.equal((await send('block',{target:proof})).status,200)
    assert.equal(reports.length,0)
    for(const [key,row] of seats)if(row.seat===1)seats.delete(key)
    failAlert=true
    assert.equal((await send('report',{target:proof})).status,503)
    assert.equal(reports.length,0)
    assert.equal(alerts.length,0)
    assert.equal(audits.some(a=>a.action==='CAMPUS_LECTURE_REPORT_SUBMITTED'),false)
    failAlert=false
    assert.equal((await send('report',{target:proof})).status,200)
    assert.equal((await send('report',{target:proof})).status,200)
    assert.equal(reports.length,1)
    assert.equal(alerts.length,1)
    assert.deepEqual(alerts[0],{userId:'admin-1',type:'AGENT',title:'بلاغ تواصل في المحاضرة',
      body:'يوجد بلاغ يحتاج مراجعة داخل لوحة الإدارة.',link:'/admin?tab=campus'})
    assert.equal(mails.length,0)
    for(const secret of [reports[0].message,'Real learner','second','one','مقعد'])assert(!JSON.stringify(alerts[0]).includes(secret))
    assert.equal(reports[0].requesterId,'second')
    assert.match(reports[0].message,/المبلّغ عنه/)
    assert.equal(audits.some(a=>a.action==='CAMPUS_LECTURE_REPORT_SUBMITTED'),true)
    assert(!JSON.stringify(reports).includes('only for pair'))
    assert.equal((await share('learner',pairA)).contact,undefined)
    assert.equal((await share('second',pairB)).contact,undefined)
    user=student
    cohortId='b'
    assert.equal((await (await read()).json()).board,null)
    enrolled=false
    assert.equal((await read()).status,403)
    user=teacher
    assert.equal((await send('end')).status,409)
    assert.equal(scheduleWrites,0)
    assert.equal(schedule.endsAt.getTime(),ending)
    assert.equal(isJoinWindowOpen(schedule),true)
    user=student
    enrolled=true
    assert.equal((await read()).status,200)
    assert.equal((await (await read()).json()).join,'embedded')
    schedule.startsAt=new Date(Date.now()+5*60000)
    const early=await (await read()).json()
    assert.equal(early.early,true)
    assert.equal(early.live,false)
    schedule.startsAt=new Date(0)
    schedule.endsAt=new Date(Date.now()-1000)
    assert.equal(isJoinWindowOpen(schedule),false)
    assert.equal((await read()).status,403)
    schedule.endsAt=new Date(ending)
    user=teacher
    closed=true
    assert.equal((await send('publish')).status,403)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
