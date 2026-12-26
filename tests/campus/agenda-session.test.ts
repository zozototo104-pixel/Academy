import {test} from 'bun:test'
import assert from 'node:assert/strict'

// Exercise the real session and role checks in GET, with synthetic data
// underneath. No DB, outbound mail, model, or production identities.
test('personal agenda reauthorizes each turn including a revoked session',()=>{
  const run=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let actor=null, studentReads=0, staffReads=0, busy=false
    mock.module('next/server',()=>({NextRequest:Request, NextResponse:Response}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where})=>{
        assert.equal(where.userId,actor.id)
        return [{id:'enrollment-'+actor.id,programId:'p',status:'ACTIVE'}]
      }},
      admissionApplication:{findMany:async({where})=>{
        assert.equal(where.userId,actor.id)
        return [{id:'admission-'+actor.id,programId:'p',status:'APPROVED'}]
      }},
    }}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>busy?new Response(null,{status:429}):null}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async(...args)=>{
      studentReads++
      assert.equal(args.at(-1).userId,actor.id)
      return {role:'STUDENT',programs:[{id:'p',title:'برنامج'}],
        todayTasks:[{kind:'payment',programId:'p',title:'فاتورة '+actor.id,resourceId:'bill'}]}
    }}))
    mock.module('@/lib/account-meetings',()=>({accountMeetings:async id=>{
      assert.equal(id,actor.id)
      return []
    }}))
    mock.module('@/lib/campus-today-meetings',()=>({readStudentTodayMeetings:async user=>{
      assert.equal(user.id,actor.id)
      return []
    }}))
    mock.module('@/lib/campus-today-staff',()=>({readStaffToday:async user=>{
      staffReads++
      assert.deepEqual(user,{id:actor.id,role:actor.role})
      return []
    }}))
    const {GET}=await import('./src/app/api/campus/today/route')
    const {agendaFacts}=await import('./src/lib/campus-today-dialogue')
    const read=async()=>{
      const response=await GET(new Request('https://campus.invalid/api/campus/talk?accountId=foreign',{
        method:'POST',body:JSON.stringify({userId:'foreign',role:'ADMIN',programId:'other'})}))
      if(!busy) assert.match(response.headers.get('Cache-Control'),/private, no-store/)
      return response
    }
    const student={id:'sample',role:'STUDENT',email:'qa@example.invalid',emailVerifiedAt:new Date(),status:'ACTIVE'}
    for(const candidate of [null,{...student,role:'VISITOR'},{...student,emailVerifiedAt:null},
        {...student,email:''},{...student,status:'SUSPENDED'},{...student,role:'SUPERVISOR',status:'DISABLED'}]){
      actor=candidate
      assert.equal((await agendaFacts(read))[0].type,'today_access')
    }
    assert.equal(studentReads+staffReads,0)
    for(const id of ['A','B','C','D','E']){
      actor={...student,id}
      const facts=await agendaFacts(read,'p')
      assert.equal(facts.length,1)
      assert.ok(facts[0].value.includes('فاتورة '+id))
      assert.doesNotMatch(JSON.stringify(facts),/foreign|example.invalid/)
    }
    actor={...actor,status:'SUSPENDED'}
    assert.equal((await agendaFacts(read))[0].type,'today_access')
    actor=student
    busy=true
    await assert.rejects(agendaFacts(read))
    assert.equal(studentReads,5)
    busy=false
    for(const role of ['ADMIN','SUPERVISOR']){
      actor={...student,role}
      assert.equal((await agendaFacts(read))[0].type,'today_empty')
    }
    assert.equal(staffReads,2)
    assert.equal(studentReads,5)
  `],{cwd:process.cwd(),stderr:'pipe'})
  assert.equal(run.exitCode,0,run.stderr.toString())
})
