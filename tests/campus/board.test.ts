import {test,expect} from 'bun:test'
test('live classroom checks lecturer, audience, session time and privacy on every read and write',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import {NextRequest} from 'next/server'
    import assert from 'node:assert/strict'
    let locked=false
    let user=null, cohortId='a', closed=false, enrolled=true
    const stored=new Map()
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/lectures/config',()=>({isExternalLectureZoomBlocked:()=>false,isLecturesEnabled:()=>true,isLecturesEnabledForProgram:id=>id==='p'}))
    mock.module('@/lib/lectures/access',()=>({getActiveLectureProgramIds:async()=>enrolled?['p']:[]}))
    mock.module('@/lib/lectures/cohort-audience',()=>({studentLectureAudience:(id,ids)=>({id,ids})}))
    mock.module('@/lib/progression',()=>({progressionGate:async()=>({open:!locked})}))
    mock.module('@/lib/db',()=>({db:{
      unit:{findFirst:async()=>({semester:2,program:{category:'DIPLOMA'}})},
      enrollment:{findUnique:async()=>({id:'e'})},
      lectureSession:{findMany:async({where})=>{
        if(!where.endsAt.gt||!where.startsAt.lte||closed)return []
        if(where.OR&&where.OR[0].lecturerId!=='teacher')return []
        if(where.series&&(!where.series.ids.includes('p')||where.series.id!==user.id))return []
        return [{id:'one',seriesId:'s',series:{programId:'p',cohortId,unitId:'u'},title:'live',startsAt:new Date(0)}]
      }},
      campusBoardEntry:{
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
    user=student
    locked=true
    assert.equal((await read()).status,403)
    assert.equal((await send('raise')).status,403)
    locked=false
    assert.equal((await send('publish',{role:'ADMIN'})).status,403)
    assert.equal((await send('raise')).status,200)
    assert.equal((await (await read()).json()).raised,true)
    user={...student,id:'second'}
    const view=await (await read()).json()
    assert.equal(view.raised,false)
    assert.equal(view.board.text,'test')
    assert.deepEqual(view.hands,[])
    user=teacher
    const {hands}=await (await read()).json()
    assert.equal(hands[0].name,'Private')
    assert.equal((await send('resolve',{slot:hands[0].slot})).status,200)
    user=student
    assert.equal((await (await read()).json()).raised,false)
    cohortId='b'
    assert.equal((await (await read()).json()).board,null)
    enrolled=false
    assert.equal((await read()).status,403)
    closed=true
    user=teacher
    assert.equal((await send('publish')).status,403)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
