import {test,expect} from 'bun:test'
test('live classroom checks lecturer, audience, session time and privacy on every read and write',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import {NextRequest} from 'next/server'
    import assert from 'node:assert/strict'
    let locked=false
    let user=null, cohortId='a', closed=false, enrolled=true
    let phase='SCHEDULED'
    const events=[]
    process.env.NEXTAUTH_SECRET='only-in-test'
    delete process.env.CAMPUS_APPROVED_TURN_URLS
    const blocks=new Set(),reports=[]
    const sent=new Set()
    const setting={createMany:async({data:[{key}]})=>{if(sent.has(key))return {count:0};sent.add(key);return {count:1}},findMany:async()=>[...blocks].map(key=>({key})),upsert:async({create})=>blocks.add(create.key)}
    const humanHandoffRequest={create:async({data})=>reports.push(data)}
    const stored=new Map()
    const seats=new Map()
    const attendance=new Set()
    const campusPresence={findUnique:async({where})=>seats.get(where.actor),
      findMany:async({where})=>[...seats.values()].filter(r=>r.room===where.room),
      deleteMany:async({where})=>{if(!where.updatedAt)seats.clear();return {count:1}},
      upsert:async({create})=>seats.set(create.actor,create)
    }
    let auditFailed=false
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/lectures/config',()=>({isExternalLectureZoomBlocked:()=>false,isLecturesEnabled:()=>true,isLecturesEnabledForProgram:id=>id==='p'}))
    mock.module('@/lib/lectures/access',()=>({getActiveLectureProgramIds:async()=>enrolled?['p']:[]}))
    mock.module('@/lib/lectures/cohort-audience',()=>({studentLectureAudience:(id,ids)=>({id,ids})}))
    mock.module('@/lib/progression',()=>({progressionGate:async()=>({open:!locked})}))
    mock.module('@/lib/db',()=>({db:{
      setting,campusPresence,$transaction:async f=>{
        const saved=phase
        try{return await f({setting,humanHandoffRequest,campusPresence,lectureSession:{updateMany:async({data})=>{phase=data.status;return {count:1}}},
          auditLog:{create:async({data})=>{if(auditFailed)throw Error('audit');events.push(data.action)}}})}
        catch(e){phase=saved;throw e}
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
      lectureSession:{updateMany:async({data})=>{phase=data.status;return {count:1}},findMany:async({where})=>{
        if(!where.endsAt.gt||!where.startsAt.lte||closed)return []
        if(where.OR&&where.OR[0].lecturerId!=='teacher')return []
        if(where.series&&(!where.series.ids.includes('p')||where.series.id!==user.id))return []
        return [{id:'one',seriesId:'s',deliveryMode:'EXTERNAL_LINK',meetingUrl:'https://zoom.us/j/123',provider:'ZOOM',status:phase,series:{programId:'p',cohortId,unitId:'u'},title:'live',startsAt:new Date(0)}]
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
    assert.equal((await send('start')).status,200)
    const pulse=()=>send('pulse',{tab:'aaaaaaaaaaaaaaaa'})
    assert.equal((await pulse()).status,200)
    user=student
    assert.equal((await send('end')).status,403)
    locked=true
    assert.equal((await pulse()).status,403)
    assert.equal((await read()).status,403)
    assert.equal((await send('raise')).status,403)
    locked=false
    assert.equal((await send('publish',{role:'ADMIN'})).status,403)
    assert.equal((await send('raise')).status,200)
    assert.equal((await (await read()).json()).raised,true)
    const own=await (await pulse()).json()
    assert.equal(own.join,'embedded')
    assert.equal(own.attendance,'JOINED')
    assert.equal(own.live,true)
    assert.equal(own.people.find(p=>p.mine).signal,'hand')
    assert.equal(own.people.find(p=>p.mine).seat,1)
    assert.equal(own.people.some(p=>p.teacher),true)
    assert(!JSON.stringify(own).includes('zoom.us'))
    user={...student,id:'second'}
    const second=await (await pulse()).json()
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
    await share('learner',{...pairA,exchange:{...text,voice:'firstvoice000000'}})
    const muted=(await share('second',{...pairB,exchange:{...text,voice:'secondvoice00000'}})).contact
    assert.equal(muted.voiceReady,false)
    for(const k of ['voice','channel','ice','description'])assert.equal(muted[k],undefined)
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
    assert.equal((await send('report',{target:proof})).status,200)
    assert.equal((await send('report',{target:proof})).status,200)
    assert.equal(reports.length,1)
    assert(!JSON.stringify(reports).includes('only for pair'))
    assert.equal((await share('learner',pairA)).contact,undefined)
    assert.equal((await share('second',pairB)).contact,undefined)
    user=student
    cohortId='b'
    assert.equal((await (await read()).json()).board,null)
    enrolled=false
    assert.equal((await read()).status,403)
    user=teacher
    auditFailed=true
    assert.equal((await send('end')).status,503)
    assert.equal(phase,'LIVE')
    auditFailed=false
    assert.equal((await send('end')).status,200)
    assert.deepEqual(events,['CAMPUS_LIVE','CAMPUS_ENDED'])
    closed=true
    assert.equal((await send('publish')).status,403)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
