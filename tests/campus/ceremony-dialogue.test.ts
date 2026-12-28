/// <reference types="bun-types" />
import {test,expect} from 'bun:test'
test('student talk POST binds ceremony focus, masks facts and revalidates across composition',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  globalThis.fetch=async()=>{throw Error('external fetch')}
const now = Date.now()
const serial = 'AACT-C-2026-00001'
const graduated = {
  userId: 'student-a', programId: 'p1', status: 'COMPLETED', certificateNo: serial,
  createdAt: new Date(now - 400 * 86_400_000), academicStartedAt: new Date(now - 400 * 86_400_000),
  extensionDays: 0, renewedUntil: null, program: { maxStudyDays: 400, category: 'PROGRAM' },
}
const base = {
  id: 'secret-certificate-id', type: 'PROGRAM_COMPLETION', valid: true, revokedAt: null, legacy: false,
  userId: 'student-a', program: 'Programme officiel', serial,
  holderName: 'Private Name', issuedAt: new Date(now - 2 * 3600_000),
  ceremony: null, admissionId: null, enrollmentId: null,
  admission: { userId: 'student-a', programId: 'p1' }, enrollment: { ...graduated },
}

  const actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
  const question='متى موعد حفل تخرجي في هذا البرنامج؟'
  let composed=0,leaked=false
  let reads=0,ordinary=0,mode='',current=actor
  const secret=/secret-certificate-id|AACT-C-|Private Name|Programme officiel|student-a|campus\/graduation\//
  mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async()=>({ok:true})}))
  mock.module('@/lib/db',()=>({db:{certificate:{findMany:async args=>{
    if(mode==='oracle')return [base]
    reads++
    assert.deepEqual(args.where.id.in,['secret-certificate-id'])
    if(mode==='missing')return []
    if(mode==='sibling')return [{...base,id:'sibling'}]
    if(mode==='otherProgram')return [{...base,admission:null,enrollment:{...graduated,programId:'p2'}}]
    if(mode==='legacy')return [{...base,legacy:true,enrollment:{...graduated,certificateNo:null}}]
    if(mode==='switch')current={...actor,id:'student-b'}
    return [{...base,ceremony:mode==='received'||mode==='changed'||(mode==='before'&&reads>1)?{completedAt:new Date(),userId:actor.id}:null}]
  }}}}))
  mock.module('@/lib/campus-certificate-facts',()=>({
   readCampusCertificateFacts:async()=>{ordinary++;return {status:'ok',certificates:[],pending:[],truncated:false}},
   verifyCampusCertificateFacts:async()=> 'ok'
  }))
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))

  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>current,getCurrentUser:async()=>current}))
  const programs=['p1','p2'].map((id,i)=>({id,title:i?'العلوم':'الإدارة',state:'graduated',study:false,supervisor:null}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({
   context:{role:'STUDENT',name:null,programs,cards:[]},minimalBinding:true,
   binding:{role:'STUDENT',actorId:actor.id,publicProgramIds:[],enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e'+p.id})),admissions:[],
    certificates:mode==='unbound'?undefined:[{programId:'p1',certificateId:base.id},{programId:'p2',certificateId:'sibling'}]}
  })}))
  mock.module('@/lib/text-ai',()=>({textAiCompleteJson:async()=>{throw Error('unexpected JSON')},textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    const d={index:1,polarity:'positive',owner:mode==='foreign'?'other':'self',scope:mode==='broad'?'account':'programme',service:'certificates.status'}
    if(!['ordinary','excluded','contrast','untyped'].includes(mode))d.qualifier={kind:'ceremony',...(mode==='inject'?{id:base.id}:{})}
    const raw=JSON.stringify({mode:'tools',decisions:[d]})
    opts.validate(raw)
    return raw
   }
   composed++
   leaked ||= secret.test(JSON.stringify(opts.history))||JSON.stringify(opts.history).includes(appointment)
   assert.doesNotMatch(JSON.stringify(opts.history),secret)
   assert.ok(!JSON.stringify(opts.history).includes(appointment))
   if(mode==='after')mode='changed'
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {GET}=await import('./src/app/api/campus/graduation/route')
  mode='oracle'
  const res=await GET({nextUrl:new URL('http://127.0.0.1/api/campus/graduation'),headers:new Headers()})
  assert.equal(res.status,200)
  const appointment=(await res.json()).events[0].appointment
  assert.ok(appointment)
  const {POST}=await import('./src/app/api/campus/talk/route')

  for(const scenario of ['scheduled','received','legacy','ordinary','misdirected','excluded','contrast','withoutFocus','untyped','sibling','otherProgram','missing','unbound','foreign','inject','broad','wrongFocus','before','after','switch']){
   reads=ordinary=composed=0;current=actor;mode=scenario
   const q=['misdirected','contrast'].includes(mode)?'بدي حالة شهادتي فقط، مش موعد الحفل.':
    ['excluded','withoutFocus'].includes(mode)?'هل صدرت شهادتي لهذا البرنامج؟ بدون تفاصيل حفل التخرج.':
    ['ordinary','wrongFocus'].includes(mode)?'هل صدرت شهادتي لهذا البرنامج؟':question
   const res=await POST(new Request('http://127.0.0.1/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'research',question:q,programId:'p1'})}))
   const reply=await res.json()
   console.error({scenario,reads,ordinary,outcome:reply.outcome,answer:reply.answer})
   assert.doesNotMatch(JSON.stringify(reply),secret)
   if(scenario==='scheduled'){assert.equal(reads,3);assert.ok(reply.answer.includes(appointment))}
   else assert.ok(!JSON.stringify(reply).includes(appointment))
   assert.equal(leaked,false)
   if(scenario==='legacy')assert.match(reply.answer,/متاح الآن/)
   if(['missing','sibling','otherProgram'].includes(scenario))assert.equal(reply.outcome,'empty')
   if(scenario==='foreign')assert.equal(reply.outcome,'denied')
   if(scenario==='before')assert.equal(composed,0)
   if(scenario==='after')assert.equal(mode,'changed')
   if(scenario==='received')assert.match(reply.answer,/استلمت/)
   if(['ordinary','excluded','contrast'].includes(scenario)){assert.equal(reads,0);assert.ok(ordinary>0)}
   else assert.equal(ordinary,0)
   if(['misdirected','withoutFocus','foreign','inject','unbound','broad','wrongFocus','untyped'].includes(scenario))assert.equal(reads,0)
   if(['before','after','switch'].includes(scenario))assert.notEqual(reply.outcome,'answer')
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
