import {expect,test} from 'bun:test'

test('exact supervisor admission code queries just that authorized row; conflicting names fail closed without a roster payload',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const actor={id:'sup',role:'SUPERVISOR',status:'ACTIVE',email:'sup@example.test'}
    const pairs=[{userId:'s1',programId:'p1'},{userId:'s1',programId:'p2'},{userId:'s2',programId:'p1'}]
    const candidate={id:'ad1',userId:'s1',programId:'p1',supervisorId:'sup',fullName:'طالب اختبار',reference:'AACT-2026-TEST',program:'QA P1',programRef:{titleAr:'QA P1'}}
    let queries=0,conflicts=0,check=false,broken=false,assigned=true,missing=false
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor}))
    mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:pairs})}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findMany:async({where,take,select})=>{
        queries++;assert.deepEqual(where.OR,pairs);assert.equal(where.reference.mode,'insensitive');assert.ok(where.reference.equals);assert.equal(take,2)
        assert.deepEqual(Object.keys(select).sort(),['fullName','id','program','programId','programRef','reference','supervisorId','userId'])
        return missing||where.reference.equals!==candidate.reference?[]:[candidate]
      },findFirst:async({where,select})=>{assert.deepEqual(where,{userId:'s1',programId:'p1'});assert.deepEqual(select,{id:true,supervisorId:true});return {id:'ad1',supervisorId:assigned?'sup':'other'}}},
      $queryRaw:async(sql,...values)=>{conflicts++;assert.match(sql.join(' '),/SELECT EXISTS/);assert.deepEqual(JSON.parse(values[0]),pairs);assert.ok(values.includes('ad1'));assert.ok(values.includes('sup'));if(broken)throw Error('lookup unavailable');return [{conflict:check}]},
    }}))
    const {campusSupervisorRosterDigest}=await import('./src/lib/campus-read-binding')
    const {readBoundSupervisorServiceTarget}=await import('./src/lib/campus-supervisor-service-target')
    const scope={kind:'account',role:'SUPERVISOR',actorId:'sup',enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
    const ask=q=>readBoundSupervisorServiceTarget(scope,q,'openStudentRecord')
    const exact=await ask('افتح بطاقة AACT-2026-TEST');assert.equal(exact.status,'ok');assert.match(exact.href,/studentId=s1&programId=p1&admissionId=ad1/);assert.equal(queries,1);assert.equal(conflicts,1)
    check=true;assert.equal((await ask('افتح بطاقة طالب ثاني AACT-2026-TEST')).status,'clarify');check=false
    broken=true;assert.equal((await ask('افتح AACT-2026-TEST')).status,'unavailable');broken=false
    assigned=false;assert.equal((await ask('افتح AACT-2026-TEST')).status,'unavailable');assigned=true
    const before=queries;assert.equal((await ask('افتح AACT-2026-TEST وAACT-2026-OTHER')).status,'clarify');assert.equal(queries,before)
    for(const input of ['افتح بطاقة طالب اختبار رقم الطلب 9374','افتح بطاقة طالب اختبار REF-9374','افتح بطاقة طالب اختبار AACT-2026-TEST وREF-9374','افتح بطاقة طالب اختبار مرجع الطلب UNKNOWN-REF']){
      assert.equal((await ask(input)).status,'clarify',input)
    }
    missing=true;const count=conflicts;assert.equal((await ask('افتح AACT-2026-TEST')).status,'clarify');assert.equal(conflicts,count)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
