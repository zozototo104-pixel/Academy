import {expect,test} from 'bun:test'

// Actual ordered POST path and adapters. Each source is isolated from network and DB.
for(const service of ['program.progress','program.units','supervisor.notes','training.plan']){
 for(const scenario of ['denied','changed','unavailable','initial_failure','answer','stable_empty']){
  test(service+' empty snapshot: '+scenario,()=>{
   const run=Bun.spawnSync([process.execPath,'-e',String.raw`
import {mock} from 'bun:test'
import assert from 'node:assert/strict'
const {SERVICE:service,SCENARIO:scenario}=process.env
const training=service==='training.plan', supervisor=service==='supervisor.notes', units=service==='program.units'
const question=training?'شو أنشطة التدريب في برنامج التدريب والقيادة؟':supervisor?'مين مشرفي في برنامج التدريب والقيادة؟':units?'شو وحداتي في برنامج التدريب والقيادة؟':'شو تقدمي في برنامج التدريب والقيادة؟'
const programId='p-a'
const user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'fixture@example.invalid',emailVerifiedAt:new Date()}
const programs=['p-a','p-b'].map((id,i)=>({id,title:i?'إدارة المشاريع والقيادة':'التدريب والقيادة',state:'active',study:true,supervisor:null}))
const binding={actorId:user.id,role:user.role,publicProgramIds:[],
 enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e-'+p.id})),
 admissions:programs.map(p=>({programId:p.id,admissionId:'a-'+p.id})),certificates:[]}
let unexpected=0
const stop=()=>{unexpected++;throw Error('unexpected external access')}
globalThis.fetch=stop
mock.module('@/lib/db',()=>({db:new Proxy({},{get:stop})}))
mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
mock.module('@/lib/campus-access',()=>({accessUser:async()=>user,libraryAllowedForUser:async()=>true}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
mock.module('@/lib/supervisor-records',()=>({supervisorRecords:stop}))
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({context:{role:user.role,programs,cards:[],name:null,grantStatus:'verified'},binding,minimalBinding:true})}))
const reads=[],checks=[]
const marker='FixtureSource'
const rows=scenario==='answer'?(supervisor?[{programTitle:marker,scopeState:'verified',mode:'HUMAN',supervisor:{state:'verified',name:'FixtureSupervisor',messages:2},visibleResearchMessages:3}]:
 [{programTitle:marker,studyState:'CURRENT',progress:{completed:1,total:2,percent:50},visibleUnits:{rows:[{title:marker,semester:1,complete:true}],truncated:false}}]):[]
const plan={title:marker,progress:'Fixture progress',reading:[{title:marker}],assignments:[marker],exams:[marker],passed:0,unitsHref:'/dashboard/program/p-a?section=units',assignmentsHref:'/dashboard/program/p-a?section=assignments',examsHref:'/dashboard/program/p-a?section=exams'}
const snapshot=JSON.stringify(rows)
function bound(target,scope){
 assert.equal(target,programId);assert.equal(scope.actorId,user.id);assert.equal(scope.programId,programId);assert.deepEqual(scope.enrollmentIds,['e-p-a'])
 if(supervisor)assert.deepEqual(scope.admissionIds,['a-p-a'])
}
function read(target,scope){bound(target,scope);reads.push({target,scope});return scenario==='initial_failure'?{status:'unavailable'}:{status:'ok',truncated:false,scope:'program',...(supervisor?{supervision:rows}:{programs:rows})}}
async function verify(actual,target,scope){bound(target,scope);checks.push({actual,target,scope});return scenario==='answer'||scenario==='stable_empty'?'ok':scenario}
mock.module('@/lib/campus-study-facts',()=>({readCampusStudyFacts:async(target,includeUnits,scope)=>{assert.equal(includeUnits,units);return read(target,scope)},verifyCampusStudyFacts:async(actual,target,includeUnits,scope)=>{assert.equal(includeUnits,units);return verify(actual,target,scope)}}))
mock.module('@/lib/campus-supervision-facts',()=>({readCampusSupervisionFacts:read,verifyCampusSupervisionFacts:verify}))
mock.module('@/lib/campus-study-plan',()=>({readCampusStudyPlanResult:async(target,scope)=>{
 bound(target,scope)
 const first=reads.length===0
 if(first)reads.push({target,scope});else checks.push({target,scope})
 if(scenario==='initial_failure'||(!first&&scenario==='unavailable'))return {status:'unavailable'}
 if(!first&&scenario==='denied')return {status:'denied'}
 if(scenario==='answer'||(!first&&scenario==='changed'))return {status:'ok',plan}
 return {status:'empty'}
}}))
mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
 if(opts.system.includes('عقل فهم واحد')){
   const {fixtureDialogue}=await import('./tests/campus/dialogue-model-fixtures.ts')
   return fixtureDialogue({selectedProgrammePresent:true,decisions:[{index:1,text:question,polarity:'positive',owner:'self',service,confidence:0.98}]})
 }
 const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
 return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
}}))
const {POST}=await import('./src/app/api/campus/talk/route')
const res=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',programId,question})}))
const body=await res.json()
assert.equal(res.status,200)
assert.equal(unexpected,0)
assert.equal(reads.length,1)
assert.equal(checks.length,scenario==='initial_failure'?0:2,'source must recheck before and after composition')
if(!training)for(const check of checks)assert.deepEqual(check,{actual:snapshot,...reads[0]})
else for(const check of checks)assert.deepEqual(check,reads[0])
const outcome=({answer:'answer',stable_empty:'empty',denied:'denied'})[scenario]??'unavailable'
assert.deepEqual(body.parts.map(p=>p.outcome),[outcome],JSON.stringify(body))
assert.equal(body.answer.includes(marker),scenario==='answer')
assert.doesNotMatch(body.answer,/إدارة المشاريع والقيادة|(?:^|[^0-9٠-٩])(?:0|٠)٪/)
if(outcome!=='answer')assert.deepEqual([...(body.actions??[]),...(body.parts[0].actions??[])],[])
`],{env:{PATH:process.env.PATH,NODE_ENV:'test',SERVICE:service,SCENARIO:scenario},stderr:'pipe'})
   expect(run.exitCode,run.stderr.toString()).toBe(0)
  })
 }
}
