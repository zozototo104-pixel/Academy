import {test,expect} from 'bun:test'
test('live seats isolate rooms, reserve once, reject collisions and ignore a stale tab leaving',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    let status='ACTIVE'
    const rows=new Map()
    const table={
      deleteMany:async({where})=>{
        for(const [key,r] of rows)if((!where.room||r.room===where.room)&&(!where.actor||r.actor===where.actor)&&
          (!where.tab||where.tab===r.tab)&&(!where.updatedAt||r.updatedAt<where.updatedAt.lt))rows.delete(key)
        return {count:1}
      },
      findMany:async({where})=>[...rows.values()].filter(r=>(!where.room||r.room===where.room)&&(!where.updatedAt||r.updatedAt>=where.updatedAt.gte)),
      upsert:async({create})=>rows.set(create.actor,create)
    }
    const db={campusPresence:table,$transaction:async f=>f({campusPresence:table}),enrollment:{findUnique:async()=>({status})},admissionApplication:{findFirst:async()=>null}}
    let user=null
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u?.role==='STUDENT'}))
    mock.module('@/lib/enrollment-status',()=>({enrollmentArchiveMode:()=>null,studyPeriodFields:{}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    const {GET,POST}=await import('./src/app/api/campus/presence/route')
    const {seatChoice}=await import('./src/lib/campus-presence')
    assert.equal(seatChoice(undefined,[],null,12),12)
    assert.equal(seatChoice(undefined,[12],null,12),1)
    assert.equal(seatChoice(undefined,[],5,12),5)
    assert.equal(seatChoice(undefined,[],null,251),1)
    assert.equal(seatChoice(0,[],null),null)
    assert.equal(seatChoice(251,[],null),null)
    assert.equal(seatChoice(1.5,[],null),null)
    const url='https://campus.invalid/api/campus/presence'
    const call=(extra={})=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify({tab:'aaaaaaaaaaaaaaaa',action:'pulse',place:'practice',scope:'p',signal:'',...extra})}))
    assert.equal((await call()).status,403)
    user={id:'one',role:'STUDENT'}
    assert.equal((await GET(new NextRequest(url))).status,403)
    assert.equal((await call({place:'meetings'})).status,403)
    assert.equal((await call({place:'graduation'})).status,403)
    status='CERTIFIED'
    assert.equal((await call({place:'graduation'})).status,200)
    assert.equal((await call({place:'alumni'})).status,200)
    assert.equal((await call({place:'practice'})).status,403)
    status='ACTIVE'
    assert.equal((await call({place:'lecture-hall'})).status,403)
    assert.equal((await call({signal:'hand'})).status,403)
    assert.equal((await call({role:'ADMIN'})).status,200)
    user={id:'two',role:'STUDENT'}
    assert.equal((await call({seat:1})).status,409)
    const view=await (await call()).json()
    assert.equal(view.people.length,2)
    assert.equal(view.people[1].seat,2)
    assert.equal(view.people[0].mine,false)
    assert.equal(view.people[0].teacher,false)
    assert(!('actor' in view.people[0]))
    assert.equal((await (await call({seat:3})).json()).people[1].seat,3)
    await call({tab:'bbbbbbbbbbbbbbbb'})
    await call({action:'leave'})
    assert.equal(rows.size,2)
    assert.equal((await (await call({scope:'other'})).json()).people.length,1)
    await call({scope:'other',action:'leave'})
    assert.equal(rows.size,1)
    for(const r of rows.values())r.updatedAt=new Date(0)
    assert.equal((await (await call()).json()).people[0].seat,1)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('contended seat retries wait for the room before reading the next free spot',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const rows=new Map()
    let attempts=0,locks=0,tail=Promise.resolve()
    const db={campusPresence:{deleteMany:async()=>{}},$transaction:async work=>{
      let release
      const tx={
        $executeRaw:async(sql,room)=>{
          assert.match(sql[0],/pg_advisory_xact_lock/)
          assert.equal(room,'campus-seat:study-hall')
          locks++
          const before=tail
          tail=new Promise(r=>release=r)
          await before
        },
        campusPresence:{
          deleteMany:async()=>{},
          findMany:async()=>[...rows.values()],
          upsert:async({create})=>{
            attempts++
            await Bun.sleep(2)
            if([...rows.values()].some(r=>r.seat===create.seat))throw Object.assign(new Error('busy'),{code:'P2002'})
            rows.set(create.actor,create)
          }
        }
      }
      try{return await work(tx)}finally{release?.()}
    }}
    mock.module('@/lib/db',()=>({db}))
    const {pulse}=await import('./src/lib/campus-presence')
    const joined=await Promise.all(Array.from({length:16},(_,i)=>pulse({actor:'user'+i,room:'study-hall',seated:true})))
    assert.ok(joined.every(Boolean))
    assert.equal(new Set([...rows.values()].map(r=>r.seat)).size,16)
    assert.equal(locks,15)
    assert.equal(attempts,31)
  `])
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
