import {test,expect} from 'bun:test'
// Study hall: a student studying a unit/assignment/exam on the platform
// appears seated in the campus hall; admin sees name/program/activity/
// start, a supervisor only assigned students in that program, another
// student only anonymous seats, a visitor nothing; seats expire with the
// presence cutoff. Identity/program/title are server-derived.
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
    const enrollments={'one:p1':{id:'e1',status:'ACTIVE',program:{titleAr:'دبلوم إدارة الأزمات'}},
      'two:p2':{id:'e2',status:'ACTIVE',program:{titleAr:'ماجستير إدارة الأعمال'}}}
    const db={campusPresence:table,$transaction:async f=>f({campusPresence:table}),
      unit:{findUnique:async({where})=>({u1:{title:'وحدة التخطيط',programId:'p1',status:'APPROVED'}})[where.id]||null},
      programAssignment:{findUnique:async({where})=>({a1:{title:'واجب دراسة حالة',programId:'p2',status:'PUBLISHED'}})[where.id]||null},
      exam:{findUnique:async({where})=>({x1:{title:'امتحان الوحدة الأولى',status:'READY',unit:{programId:'p1'}}})[where.id]||null},
      programExam:{findUnique:async()=>null},
      programStudyGuide:{findUnique:async({where})=>({g1:{title:'دليل الفصل الأول',programId:'p1',status:'PUBLISHED'},
        g2:{title:'دليل مسودة سري',programId:'p1',status:'DRAFT'}})[where.id]||null},
      book:{findFirst:async({where})=>where.id==='b1'?{title:'كتاب متاح',programId:'p1'}:null},
      enrollment:{findUnique:async({where})=>enrollments[where.userId_programId.userId+':'+where.userId_programId.programId]||null},
      admissionApplication:{findMany:async({where})=>where.supervisorId==='sup'?[{userId:'one',programId:'p1'}]:[]},
      user:{findMany:async({where})=>where.id.in.map(id=>({id,name:'طالب '+id}))}}
    let user=null
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u?.role==='STUDENT'}))
    mock.module('@/lib/enrollment-status',()=>({enrollmentArchiveMode:()=>null,studyPeriodFields:{},STUDY_READ_ENROLLMENT_STATUSES:['ACTIVE']}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    const {GET,POST}=await import('./src/app/api/campus/study/route')
    const url='https://campus.invalid/api/campus/study'
    const pulse=(kind,activityId,extra={})=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},
      body:JSON.stringify({tab:'aaaaaaaaaaaaaaaa',action:'pulse',kind,activityId,...extra})}))
    const view=async()=>{const r=await GET(new NextRequest(url));return {status:r.status,body:await r.json()}}
    // Visitor: sees nothing, cannot pulse.
    assert.equal((await view()).status,403)
    assert.equal((await pulse('unit','u1')).status,403)
    // Student one opens a unit; spoofed title/program are ignored.
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse('unit','u1',{title:'مزيف',program:'مزيف'})).status,200)
    assert.equal(rows.size,1)
    // A unit from a program the student is not enrolled in is refused.
    user={id:'two',role:'STUDENT'}
    assert.equal((await pulse('unit','u1')).status,403)
    // Student two works on an assignment in their own program.
    assert.equal((await pulse('assignment','a1')).status,200)
    // Peer student: anonymous seat only, no kind/title/name/start/groups.
    let hall=(await view()).body
    assert.equal(hall.total,2)
    assert.deepEqual(hall.groups,[])
    const other=hall.people.find(p=>!p.mine)
    assert.ok(other&&!('name' in other)&&!('kind' in other)&&!('title' in other)&&!('program' in other)&&!('startedAt' in other))
    assert.equal(hall.people.find(p=>p.mine).title,'واجب دراسة حالة')
    // Admin: everyone in detail, server-derived program and title.
    user={id:'boss',role:'ADMIN'}
    hall=(await view()).body
    const first=hall.people.find(p=>p.name==='طالب one')
    assert.equal(first.program,'دبلوم إدارة الأزمات')
    assert.equal(first.kind,'unit')
    assert.equal(first.title,'وحدة التخطيط')
    assert(first.startedAt>0)
    assert.ok(!('email' in first)&&!('phone' in first)&&!('score' in first))
    assert.equal(hall.groups.length,2)
    // Supervisor: assigned student in that program only.
    user={id:'sup',role:'SUPERVISOR'}
    hall=(await view()).body
    assert.equal(hall.people.filter(p=>p.name).length,1)
    assert.equal(hall.people.find(p=>p.name).name,'طالب one')
    user={id:'sup2',role:'SUPERVISOR'}
    hall=(await view()).body
    assert.equal(hall.people.filter(p=>p.name).length,0)
    // Switching to an exam updates the activity; same-activity pulse
    // keeps the original start time.
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse('exam','x1')).status,200)
    const started=JSON.parse([...rows.values()].find(r=>r.social.includes('"one"')).social).startedAt
    assert.equal((await pulse('exam','x1')).status,200)
    assert.equal(JSON.parse([...rows.values()].find(r=>r.social.includes('"one"')).social).startedAt,started)
    user={id:'boss',role:'ADMIN'}
    hall=(await view()).body
    assert.equal(hall.people.find(p=>p.name==='طالب one').kind,'exam')
    // Reading a published study guide seats the student as reading.
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse('reading','g1')).status,200)
    user={id:'boss',role:'ADMIN'}
    hall=(await view()).body
    const reader=hall.people.find(p=>p.name==='طالب one')
    assert.equal(reader.kind,'reading')
    assert.equal(reader.title,'دليل الفصل الأول')
    // Unpublished guide and invisible book never seat or name an activity.
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse('reading','g2')).status,403)
    assert.equal((await pulse('reading','b-secret')).status,403)
    assert.equal((await pulse('reading','b1')).status,200)
    // Leave from a stale tab keeps the seat; the owning tab removes it.
    user={id:'one',role:'STUDENT'}
    const leave=tab=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},
      body:JSON.stringify({tab,action:'leave'})}))
    await leave('bbbbbbbbbbbbbbbb')
    assert.equal(rows.size,2)
    await leave('aaaaaaaaaaaaaaaa')
    assert.equal(rows.size,1)
    // Expired seats disappear from reads.
    for(const r of rows.values())r.updatedAt=new Date(0)
    user={id:'boss',role:'ADMIN'}
    assert.equal((await view()).body.total,0)
    console.log('study-hall-ok')
  `])
  if(result.exitCode)throw new Error(result.stderr.toString())
  expect(result.stdout.toString()).toContain('study-hall-ok')
  expect(result.exitCode).toBe(0)
})
