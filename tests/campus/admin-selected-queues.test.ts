import {expect,test} from 'bun:test'
import {campusAdminSelectedFields,adminCountLabels,campusAdminGroups} from '@/lib/campus-admin-fields'

test('admin tool selects only a closed field or one explicit group, with no total or prototype field',()=>{
  expect(campusAdminSelectedFields('unpaidInvoices')).toEqual(['unpaidInvoices'])
  expect(campusAdminSelectedFields('appealQueue')).toEqual(campusAdminGroups.appealQueue)
  expect(campusAdminSelectedFields('financeCompletedToday')).toEqual(['paymentsSettledToday','paymentProofsReviewedToday','installmentAppealsDecidedToday'])
  expect(campusAdminSelectedFields('all')).toBeUndefined();expect(campusAdminSelectedFields('__proto__')).toBeUndefined()
  expect(adminCountLabels.invoicesCreatedToday).toContain('لا يعني أنها سُددت')
})

test('group expands to the existing reader, only matching official counts for intake vs completion are read and authority is rechecked',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    const calls=[]
    let role='ADMIN',revoked=false
    const user=()=>({id:'admin-fixture',role:revoked?'STUDENT':role,status:'ACTIVE',email:'fixture@example.invalid'})
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>user()}))
    const count=name=>async({where})=>{calls.push([name,where]);return 3}
    mock.module('@/lib/db',()=>({db:new Proxy({}, {get(_target,key){return {count:count(key)}}})}))
    const {readCampusAdminFields}=await import('./src/lib/campus-admin-facts')
    const {campusAdminSelectedFields}=await import('./src/lib/campus-admin-fields')
    const bound={actorId:'admin-fixture',role:'ADMIN',kind:'account',enrollmentIds:[],admissionIds:[]}
    const now=new Date('2026-12-25T09:00:00Z')
    const single=await readCampusAdminFields(campusAdminSelectedFields('unpaidInvoices'),bound,now)
    assert.deepEqual(single,{status:'ok',counts:{unpaidInvoices:3}})
    assert.deepEqual(calls,[['payment',{status:'UNPAID'}]])
    calls.length=0
    const incoming=await readCampusAdminFields(campusAdminSelectedFields('appealReceivedToday'),bound,now)
    assert.equal(incoming.status,'ok');assert.equal(calls.length,5)
    for(const [name,where] of calls){const key=name==='examAttempt'||name==='programExamAttempt'?'appealedAt':'createdAt';assert.deepEqual(Object.keys(where),[key]);assert.equal(where[key].gte.toISOString(),'2026-12-24T22:00:00.000Z');assert.equal(where[key].lt.toISOString(),'2026-12-25T22:00:00.000Z')}
    calls.length=0
    const completed=await readCampusAdminFields(campusAdminSelectedFields('appealCompletedToday'),bound,now)
    assert.equal(completed.status,'ok');assert.equal(calls.length,5)
    for(const [name,where] of calls){const key=name==='examAttempt'||name==='programExamAttempt'?'reviewedAt':'decidedAt';assert.ok(where[key]);assert.equal(where[key].gte.toISOString(),'2026-12-24T22:00:00.000Z');assert.ok(!('createdAt' in where));assert.ok(!('appealedAt' in where));}
    calls.length=0;role='STUDENT';assert.equal((await readCampusAdminFields(['pendingAdmissions'],bound,now)).status,'not_accessible');assert.equal(calls.length,0)
    role='ADMIN';revoked=true;assert.equal((await readCampusAdminFields(['unpaidInvoices'],bound,now)).status,'not_accessible');assert.equal(calls.length,0)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})

test('new admin model group reaches only exact official fields, zero access from a student role',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    let actor={id:'admin-fixture',role:'ADMIN',status:'ACTIVE',email:'fixture@example.invalid'},field='managementQueue',calls=[],baseCount=71,changeDuringPhrasing=false
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{throw Error('broad reader must not run')}}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.deepEqual(services,['admin.transactions']);assert.equal(user.id,actor.id)
      return {context:{role:actor.role,name:'Private fixture',admin:true,programs:[],cards:[]},binding:{role:actor.role,actorId:actor.id,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}
    }}))
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
      assert.equal(scope.actorId,actor.id);assert.equal(scope.kind,'account');calls.push(fields);return {status:'ok',counts:Object.fromEntries(fields.map((f,i)=>[f,baseCount+i]))}
    },readCampusAdminFacts:async()=>{throw Error('all admin fields not permitted')}}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد'))return JSON.stringify({mode:'tools',decisions:[{index:1,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',field,...(field==='unpaidInvoices'?{counterScope:{topic:'invoice',state:'unpaid',period:null}}:{})}]})
      if(changeDuringPhrasing)baseCount=88;const payload=opts.history[0].text;assert.doesNotMatch(payload.replace(/\[\[\/?C[A-Za-z0-9]+:\d+\]\]/g,''),/Private fixture|fixture@example.invalid|71|72|73/)
      const frames=[...payload.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async question=>await (await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}))).json()
    const first=await ask('شو الوضع اللي مفروض نتابعه؟');assert.equal(first.outcome,'answer');assert.deepEqual(calls,Array(3).fill(['openCampusTickets','activeDirectorBookings','pendingDirectorRecommendations']));assert.match(first.answer,/71/);assert.match(first.answer,/72/);assert.match(first.answer,/73/)
    field='appealCompletedToday';await ask('شو أنجزنا من المراجعات؟');assert.deepEqual(calls[3],['extensionRequestsDecidedToday','reopenAppealsDecidedToday','unitGradeReviewsCompletedToday','finalGradeReviewsCompletedToday','installmentAppealsDecidedToday'])
    field='unpaidInvoices';changeDuringPhrasing=true;const changed=await ask('كم فاتورة لم تُدفع؟');assert.equal(changed.outcome,'unavailable');assert.doesNotMatch(changed.answer,/71|88/);assert.deepEqual(calls.slice(6),Array(3).fill(['unpaidInvoices']));changeDuringPhrasing=false
    actor={...actor,role:'STUDENT',emailVerifiedAt:new Date()};const blocked=await ask('أعطني طوابير الإدارة');assert.equal(blocked.outcome,'unavailable');assert.equal(calls.length,9);assert.doesNotMatch(blocked.answer,/71|72|73/)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
