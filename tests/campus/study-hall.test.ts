import {encodeStudy,decodeStudy} from '../../src/lib/campus-study'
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
    const link={userId:'one',programId:'p1',status:'SUPERVISOR_ASSIGNED',supervisorId:'sup',supervisionMode:'HUMAN'}
    let links=[link],start=new Date(),submitted=[],semester=1,version=null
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
    const enrollmentLists={one:[enrollments['one:p1']],two:[enrollments['two:p2']],
      grad:[{status:'CERTIFIED',certificateNo:'C1',program:{titleAr:'دبلوم إدارة الأزمات'}}],
      done:[{status:'COMPLETED',certificateNo:null,program:{titleAr:'ماجستير إدارة الأعمال'}}],
      both:[{status:'CERTIFIED',certificateNo:'C2',program:{titleAr:'برنامج منتهٍ'}},enrollments['one:p1']],
      waiting:[{status:'SUPERVISOR_ASSIGNED',program:{titleAr:'برنامج منتظر'}}]}
    const db={campusPresence:table,$transaction:async f=>f({campusPresence:table}),
      unit:{findUnique:async({where})=>({u1:{title:'وحدة التخطيط',programId:'p1',semester,cohortCurriculumVersionId:version,status:'APPROVED'}})[where.id]||null},
      programAssignment:{findUnique:async({where})=>({a1:{title:'واجب دراسة حالة',programId:'p2',submissions:submitted,status:'PUBLISHED'}})[where.id]||null},
      exam:{findUnique:async({where})=>({x1:{title:'امتحان الوحدة الأولى',status:'READY',unit:{programId:'p1',status:'APPROVED'}}})[where.id]||null},
      examAttempt:{findFirst:async({where})=>start&&where.userId==='one'&&where.status==='STARTED'&&where.examId==='x1'?{createdAt:start}:null},
      programExam:{findUnique:async({where})=>where.id==='final'?{status:'READY',title:'نهائي',programId:'p1',durationMin:60}:null},
      programExamAttempt:{findFirst:async({where})=>start&&where.examId==='final'&&where.userId==='one'&&where.status==='STARTED'?{startedAt:start}:null},
      programStudyGuide:{findUnique:async({where})=>({g1:{title:'دليل الفصل الأول',programId:'p1',status:'PUBLISHED'},
        g2:{title:'دليل مسودة سري',programId:'p1',status:'DRAFT'}})[where.id]||null},
      book:{findFirst:async({where})=>where.id==='b1'?{title:'كتاب متاح',programId:'p1'}:null},
      enrollment:{findUnique:async({where})=>enrollments[where.userId_programId.userId+':'+where.userId_programId.programId]||null,
        findMany:async({where})=>enrollmentLists[where.userId]||[]},
      admissionApplication:{findMany:async()=>links},
      user:{findMany:async({where})=>where.id.in.map(id=>({id,name:'طالب '+id}))}}
    let user=null
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user}))
    mock.module('@/lib/student-record-ownership',()=>({isVerifiedStudent:u=>u?.role==='STUDENT'}))
    mock.module('@/lib/enrollment-status',()=>({enrollmentArchiveMode:e=>e.status==='CERTIFIED'||(e.status==='COMPLETED'&&e.certificateNo)?'GRADUATED':e.status==='EXPIRED'?'EXPIRED':null,studyPeriodFields:{},STUDY_READ_ENROLLMENT_STATUSES:['ACTIVE']}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/progression',()=>({progressionGate:async()=>({open:false})}))
    mock.module('@/lib/cohort-curriculum-scope',()=>({getCurrentCohortContentScope:async()=>({versionId:'current'})}))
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
    submitted=[{status:'GRADED'}]
    assert.equal((await pulse('assignment','a1')).status,403)
    submitted=[{status:'NEEDS_REVISION'}]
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
    for(const replacement of [{supervisorId:'other'},{status:'WITHDRAWN'},{supervisionMode:'AI'}]){
      links=[{...link,...replacement},link]
      assert.equal((await view()).body.people.some(p=>p.name||p.visit),false)
      links=links.slice(0,1)
      assert.equal((await view()).body.people.some(p=>p.name||p.visit),false)
    }
    links=[{...link,supervisionMode:'HYBRID'}]
    assert.equal((await view()).body.people.filter(p=>p.name).length,1)
    user={id:'sup2',role:'SUPERVISOR'}
    hall=(await view()).body
    assert.equal(hall.people.filter(p=>p.name).length,0)
    // Switching to an exam updates the activity; same-activity pulse
    // keeps the original start time.
    user={id:'one',role:'STUDENT'}
    semester=2
    assert.equal((await pulse('unit','u1')).status,403)
    semester=1;version='old'
    assert.equal((await pulse('unit','u1')).status,403)
    version=null
    for(const id of ['x1','final']){
      start=null
      assert.equal((await pulse('exam',id)).status,403)
      start=new Date(0)
      assert.equal((await pulse('exam',id)).status,403)
      start=new Date()
      assert.equal((await pulse('exam',id)).status,200)
    }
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
    assert.equal((await pulse('book','b1')).status,200)
    assert.equal((await view()).body.people.find(p=>p.mine).kind,'book')
    // An older server request finishing late cannot replace the selected book.
    const {pulse:writeSeat,digest}=await import('./src/lib/campus-presence')
    await writeSeat({receivedAt:new Date(Date.now()-10000),actor:digest('study:one'),role:'STUDENT',
      room:'study-hall',place:'study-hall',signal:'',tab:'bbbbbbbbbbbbbbbb',seated:true,social:null})
    assert.equal((await view()).body.people.find(p=>p.mine).kind,'book')
    // Leave from a stale tab keeps the seat; the owning tab removes it.
    user={id:'one',role:'STUDENT'}
    const leave=tab=>POST(new NextRequest(url,{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/json'},
      body:JSON.stringify({tab,action:'leave'})}))
    await leave('bbbbbbbbbbbbbbbb')
    assert.equal(rows.size,2)
    await leave('aaaaaaaaaaaaaaaa')
    assert.equal(rows.size,1)
    // Graduate without an active enrollment cannot enter; the reply is
    // bound to their record and offers the graduation hall.
    for(const id of ['grad','done']){
      user={id,role:'STUDENT'}
      const blocked=await view()
      assert.equal(blocked.status,403)
      assert.equal(blocked.body.code,'GRADUATED')
      assert.ok(blocked.body.error.includes('أنت تخرجت وتم إنهاء برنامجك'))
      assert.ok(blocked.body.error.includes('لا يوجد نشاط لك لمتابعة قراءة الوحدات أو حل الامتحانات والواجبات'))
      assert.deepEqual(blocked.body.action,{label:'الانتقال لقاعة الخريجين',href:'/campus/graduation'})
      assert.ok(!('people' in blocked.body))
    }
    // Graduate in one program but active in another keeps the hall.
    user={id:'both',role:'STUDENT'}
    assert.equal((await view()).status,200)
    // No active program (waiting / none) cannot enter either.
    for(const id of ['waiting','nobody']){
      user={id,role:'STUDENT'}
      const blocked=await view()
      assert.equal(blocked.status,403)
      assert.equal(blocked.body.code,'NO_ACTIVE_PROGRAM')
    }
    // Expired seats disappear from reads.
    for(const r of rows.values())r.updatedAt=new Date(0)
    user={id:'boss',role:'ADMIN'}
    assert.equal((await view()).body.total,0)
    rows.clear()
    for(let seat=1;seat<=250;seat++)rows.set('test'+seat,{actor:'test'+seat,room:'study-hall',seat,updatedAt:new Date()})
    user={id:'one',role:'STUDENT'}
    assert.equal((await pulse('unit','u1')).status,200)
    user={id:'two',role:'STUDENT'}
    assert.equal((await pulse('assignment','a1')).status,200)
    assert.deepEqual([...rows.values()].slice(-2).map(r=>r.seat),[251,252])
    console.log('study-hall-ok')
  `])
  if(result.exitCode)throw new Error(result.stderr.toString())
  expect(result.stdout.toString()).toContain('study-hall-ok')
  expect(result.exitCode).toBe(0)
})

test('study metadata remains decodable with long titles and escaped characters',()=>{
  const title='فقرة "نص"'.repeat(200)
  const raw=encodeStudy({userId:'one',kind:'book',activityId:'id',title,programId:'p',program:title,startedAt:1})
  expect(decodeStudy(raw)?.title).toBe(title.slice(0,300))
  expect(decodeStudy(raw)?.program).toBe(title.slice(0,300))
})

test('study hall UI shows the graduate message with a graduation-hall button',async()=>{
  const {readFileSync}=await import('node:fs')
  const ui=readFileSync(new URL('../../src/components/campus/CampusStudyHall.tsx',import.meta.url),'utf8')
  expect(ui).toContain('GRADUATED')
  expect(ui).toContain('إن كنت ترغب الانتقال لقاعة الخريجين فاضغط الزر التالي')
  expect(ui).toContain('blocked.href')
  expect(ui).toContain('blocked.label')
})
