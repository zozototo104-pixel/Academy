import {expect, test} from 'bun:test'

// Each child gets isolated route mocks. The actual planner, fact adapters,
// source guards and reply assembly run on the normal POST path.
for (const service of ['library.search', 'certificates.status', 'thesis.status']) {
  for (const scenario of ['denied', 'changed', 'unavailable', 'initial_failure', 'answer', 'stable_empty']) {
    test(service + ' snapshot: ' + scenario, () => {
      const run = Bun.spawnSync([process.execPath, '-e', String.raw`
import {mock} from 'bun:test'
import assert from 'node:assert/strict'
const {SERVICE:service, SCENARIO:scenario}=process.env
const library=service==='library.search', thesis=service==='thesis.status'
const question=library?'ابحث عن كتاب بالمكتبة':thesis?'شو مرحلة بحث التخرج عندي؟':'شو شهادتي في برنامج التدريب والقيادة؟'
const programId=thesis?undefined:'p-a'
const user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'test@example.invalid',emailVerifiedAt:new Date()}
const programs=['p-a','p-b'].map((id,i)=>({id,title:i?'إدارة المشاريع والقيادة':'التدريب والقيادة',state:'active',study:true,supervisor:null}))
const binding={actorId:user.id,role:user.role,publicProgramIds:[],
  enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e-'+p.id})),
  admissions:programs.map(p=>({programId:p.id,admissionId:'a-'+p.id})),
  certificates:programs.map(p=>({programId:p.id,certificateId:'c-'+p.id}))}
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
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({
  context:{role:user.role,programs,cards:[],name:null,grantStatus:'verified'},binding,minimalBinding:true,
})}))
const reads=[],checks=[]
const marker='FixtureSource'
const rows=scenario!=='answer'?[]:library?[{kind:'book',title:marker,programTitle:'A',semester:1,readable:true,downloadable:false}]:
  thesis?[{programTitle:marker,state:'RECORDED',stage:'PLAN_SUBMITTED'}]:
  [{programTitle:marker,type:'PROGRAM_COMPLETION',status:'AVAILABLE',issuedAt:null,serial:null}]
const payload=library?{items:rows}:thesis?{research:rows}:{certificates:rows,pending:[]}
const snapshot=JSON.stringify(library||thesis?rows:payload)
function reader(name){
  return async (target,scope)=>{
    reads.push({name,target,scope})
    if(scenario==='initial_failure')return {status:'unavailable'}
    return {status:'ok',truncated:false,...(library?{mode:'search',libraryEntitled:true}:{scope:thesis?'account':'program'}),...payload}
  }
}
async function verify(actual,target,scope){
  checks.push({actual,target,scope})
  return scenario==='answer'||scenario==='stable_empty'?'ok':scenario
}
mock.module('@/lib/campus-library-facts',()=>({hasActiveCampusExamLock:async()=>false,readCampusLibraryFacts:reader('library.search'),verifyCampusLibraryRead:verify}))
mock.module('@/lib/campus-certificate-facts',()=>({readCampusCertificateFacts:reader('certificates.status'),verifyCampusCertificateFacts:verify}))
mock.module('@/lib/campus-thesis-facts',()=>({readCampusThesisFacts:reader('thesis.status'),verifyCampusThesisFacts:verify}))
mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
  if(opts.system.includes('عقل فهم واحد')){
    const {fixtureDialogue}=await import('./tests/campus/dialogue-model-fixtures.ts')
    return fixtureDialogue({selectedProgrammePresent:!!programId,decisions:[{
      index:1,text:question,polarity:'positive',owner:'self',service,confidence:0.98,
      ...(thesis?{scope:'account'}:library?{parameters:{kind:'book',programmeFilter:'selected'}}:{}),
    }]})
  }
  const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
  return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
}}))
const {POST}=await import('./src/app/api/campus/talk/route')
const res=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({desk:'reception',programId,question})}))
const body=await res.json()
assert.equal(res.status,200)
assert.equal(unexpected,0)
assert.deepEqual(reads.map(r=>r.name),[service])
const {target,scope}=reads[0]
assert.equal(scope.actorId,user.id)
assert.equal(library?target.programId:target,programId)
if(!library&&!thesis)assert.deepEqual(scope.certificateIds,['c-p-a'])
assert.equal(checks.length,scenario==='initial_failure'?0:2,'expected verification before and after composition')
for(const check of checks)assert.deepEqual(check,{actual:snapshot,target,scope})
const outcome=({answer:'answer',stable_empty:'empty',denied:'denied'})[scenario]??'unavailable'
assert.deepEqual(body.parts.map(p=>p.outcome),[outcome])
assert.equal(body.answer.includes(marker),scenario==='answer')
if(outcome!=='answer')assert.deepEqual([...(body.actions??[]),...(body.parts[0].actions??[])],[])
`], {env:{PATH:process.env.PATH,NODE_ENV:'test',SERVICE:service,SCENARIO:scenario},stderr:'pipe'})
      expect(run.exitCode,run.stderr.toString()).toBe(0)
    })
  }
}
