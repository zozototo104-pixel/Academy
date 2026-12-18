import {test,expect} from 'bun:test'
test('study hall: platform pulse seats student, details only for admin/assigned supervisor/self, expiry hides idle',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    import {NextRequest} from 'next/server'
    const rows=new Map()
    const table={
      deleteMany:async({where})=>{
        for(const [key,r] of rows)if((!where.room||r.room===where.room)&&(!where.actor||r.actor===where.actor)&&
          (!where.tab||where.tab===r.tab)&&(!where.updatedAt||r.updatedAt<where.updatedAt.lt))rows.delete(key)
        return {count:1}
      },
      findMany:async({where})=>[...rows.values()].filter(r=>(!where.room||r.room===where.room)&&(!where.updatedAt||r.updatedAt>=where.updatedAt.gte)),
      findUnique:async({where})=>rows.get(where.actor)||null,
      upsert:async({create})=>rows.set(create.actor,{...create,updatedAt:new Date()})
    }
    const db={campusPresence:table,$transaction:async f=>f({campusPresence:table}),
      enrollment:{findUnique:async()=>({program:{titleAr:'دبلوم إدارة الأزمات'}})},
      admissionApplication:{findMany:async()=>[{userId:'one'}]},
      user:{findMany:async({where})=>where.id.in.map(id=>({id,name:'طالب '+id}))}}
    let user=null
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u?.role==='STUDENT'}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    const {GET,POST}=await import('./src/app/api/campus/study/route')
    const {classifyActivity}=await import('./src/lib/campus-study')
    assert.equal(classifyActivity('/dashboard/program/p1','?tab=units&unit=u1'),'unit')
    assert.equal(classifyActivity('/dashboard/program/p1/exam',''),'exam')
    assert.equal(classifyActivity('/campus',''),null)
    assert.equal(classifyActivity('/dashboard','?tab=payments'),null)
    const url='https://campus.invalid/api/campus/study'
    const pulse=(extra={})=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},
      body:JSON.stringify({tab:'aaaaaaaaaaaaaaaa',action:'pulse',pathname:'/dashboard/program/p1',search:'?tab=assignment',title:'واجب الأصدقاء الستة | AACT',...extra})}))
    assert.equal((await pulse()).status,403)
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse()).status,200)
    assert.equal(rows.size,1)
    user={id:'two',role:'STUDENT'}
    const peer=await (await GET(new NextRequest(url))).json()
    assert.equal(peer.total,1)
    assert.equal(peer.people[0].name,undefined)
    assert.equal(peer.people[0].title,undefined)
    user={id:'boss',role:'ADMIN'}
    const admin=await (await GET(new NextRequest(url))).json()
    assert.equal(admin.people[0].name,'طالب one')
    assert.equal(admin.people[0].program,'دبلوم إدارة الأزمات')
    assert.equal(admin.people[0].title,'واجب الأصدقاء الستة')
    assert(admin.people[0].startedAt>0)
    user={id:'sup',role:'SUPERVISOR'}
    const sup=await (await GET(new NextRequest(url))).json()
    assert.equal(sup.people[0].name,'طالب one')
    for(const r of rows.values())r.updatedAt=new Date(0)
    user={id:'boss',role:'ADMIN'}
    assert.equal((await (await GET(new NextRequest(url))).json()).total,0)
    console.log('study-hall-ok')
  `])
  expect(result.stdout.toString()).toContain('study-hall-ok')
  expect(result.exitCode).toBe(0)
})
