import {NextRequest} from 'next/server'
import {mock,test,expect,setSystemTime,afterAll,afterEach} from 'bun:test'
import {campusPartPresentation} from '@/components/campus/campus-reply-outcome'
import {campusReplyActionScopeUnchanged as permits, campusReplyActionVisible as visible} from '@/components/campus/campus-reply-action-scope'
import {parseCampusActionRequest} from '@/lib/campus-dialogue-actions'
import {isCampusReplyActionShape} from '@/lib/campus-dialogue-contract'

const originalFetch = globalThis.fetch
afterEach(() => setSystemTime())
afterAll(() => {globalThis.fetch = originalFetch; mock.restore()})
const title='إدارة سلاسل الإمداد'

const user={id:'fixture',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date(),email:'student@example.invalid'}

const reads: Array<{focusProgramId?:string,aspect?:string,focusTitles?:string[]}>=[], blocked:string[]=[]
const stop=(name:string)=>()=>{blocked.push(name);throw Error(name)}
globalThis.fetch=Object.assign(stop('network'),{preconnect:stop('preconnect')})
let target='one'
const program={findMany:async ({where,select})=>{
 if(!where.active||where.registrationStatus!=='OPEN')return stop('non-public')()
 if(select.price)return stop('unexpected price')()
 if(select.hours)reads.push({focusProgramId:where.id,aspect:select.admissionRules?'duration':'hours'})

 return ['publicA'].filter(id=>!where.id||id===where.id).map(id=>{
  const row={id,slug:id,titleAr:title,titleEn:null,category:'DIPLOMA',active:true,registrationStatus:'OPEN',credentialType:null,hours:317,admissionRules:{academicProfile:{
    durationLabel:'11 شهرًا',internalNote:'HIDDEN-567',
    hiddenSections:[]
  }}}
  return Object.fromEntries(Object.entries(row).filter(([key])=>select[key]))
 })
}}
mock.module('@/lib/db',()=>({db:new Proxy({program},{get:(_,key)=>key==='program'?program:stop('private '+String(key))()})}))
mock.module('@/lib/campus-account-status',()=>({readCampusAccountContext:stop('private account')}))
mock.module('next/server',()=>({NextResponse:Response,NextRequest,after:stop('after')}))
const actor=async()=>user
mock.module('@/lib/auth',()=>({getSessionUserForStatus:actor,getCurrentUser:actor}))
mock.module('@/lib/campus-hub',()=>({countCampus:async()=>null,deskProfile:async()=>({ai:true})}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-context',()=>({readCampusContext:stop('full context')}))
mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:stop('invoice')}))
mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:stop('balance')}))


const programs=['two','one'].map(id=>({id,title:id==='one'?'تصميم الأزياء':'هندسة الحاسوب',state:'active' as const,study:true,supervisor:null}))
const calendarChecks:string[]=[]
const appointments=['2026-01-14T21:55:00Z','2026-01-14T22:05:00Z'].map(startsAt=>({programTitle:programs[1].title,startsAt,state:'confirmed'}))
const stamp=(i:number)=>new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'}).format(new Date(appointments[i].startsAt))
function verify(id,kind,scope){
 if(id!=='one'||kind!=='advisor'||scope.actorId!==user.id||scope.programId!==id||scope.kind!=='programme')stop('bad scope')()
 calendarChecks.push(id)
}
mock.module('@/lib/campus-meeting-facts',()=>({
 readCampusMeetingFacts:async(id,kind,scope)=>{verify(id,kind,scope);return {status:'ok',advisor:{appointments,truncated:false}}},
 verifyCampusMeetingFacts:async(snapshot,id,kind,scope)=>{verify(id,kind,scope);return snapshot===JSON.stringify({personal:null,advisor:appointments})?'ok':'changed'}
}))
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({
 context:{role:user.role,name:'fixture',programs,cards:[{programId:'publicA',desk:'admissions-officer',title,detail:'',label:'فتح طلب الالتحاق',href:'/apply?program=publicA'}]},
 binding:{actorId:user.id,role:user.role,publicProgramIds:['publicA'],enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e-'+p.id})),admissions:programs.map(p=>({programId:p.id,admissionId:p.id===target?'opaque73':'opaque84'}))},minimalBinding:true
})}))
const catalog={text:'كم مدة الدراسة المعلنة لبرنامج '+title+'؟',owner:'public',service:'programs.catalog',scope:'public',parameters:{aspect:'duration',searchTitles:[title]}}
const appointment={text:'متى موعدي مع المشرف اليوم فقط؟',owner:'self',scope:'programme',service:'meetings.schedule',qualifier:{kind:'advisor'}}
const plan={text:'افتحلي صفحة فواتير برنامج تصميم الأزياء؟',owner:'self',scope:'programme',action:{kind:'open_payments',programmeRef:'named'}}
let parts: Array<typeof catalog|typeof plan|typeof appointment>=[]
mock.module('@/lib/text-ai',()=>({textAiCompleteJson:stop('unexpected json'),textAiComplete:async opts=>{
 const checked=(raw:string)=>{opts.validate?.(raw);return raw}
 if(opts.system.includes('عقل فهم واحد')){
  const input=JSON.parse(opts.history[0].text)
  const decisions=parts.map(p=>{
   const clause=input.clauses.find(c=>c.text.includes(p.text))
   if(!clause)return stop('missing source clause')()
   return {...p,index:clause.index,polarity:'positive'}
  })
  return checked(JSON.stringify({mode:'tools',decisions}))
 }
 const frames=[...opts.history[0].text.matchAll(/\[\[C([A-Za-z0-9]+):(\d+)\]\]([\s\S]*?)\[\[\/C\1:\2\]\]/g)]
 if(!frames.length)return stop('unexpected model stage')()
 return checked(JSON.stringify({nonce:frames[0][1],parts:frames.map(f=>({index:Number(f[2]),text:'بحسب السجل '+f[3].match(/\{\{F\d+\}\}/g).join(' ')}))}))
}}))
const {POST}=await import('@/app/api/campus/talk/route')
async function ask(operations:typeof parts, bound='one', selected?:string) {
 target=bound
 parts=operations
 calendarChecks.length=reads.length=blocked.length=0
 const question=parts.map(p=>p.text).join(' ')
 const res=await POST(new NextRequest('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question,programId:selected,voice:false})}))
 const reply=await res.json()

 expect(res.status).toBe(200)
 expect(blocked).toEqual([])
 return reply
}

for(const dated of [true,false])test(dated?'published duration then today only':'named plan then independent public duration',async()=>{
 setSystemTime(new Date('2026-01-14T21:50:00Z'))
 const reply=await ask(dated?[catalog,appointment]:[plan,catalog],'one','one')
 expect(reply.parts.map(p=>p.index)).toEqual([1,2])
 expect(reply.actions).toEqual([])
 const pub=reply.parts[dated?0:1],own=reply.parts[dated?1:0]
 expect(reads.length).toBeGreaterThan(0)
 expect(reads.every(r=>r.focusProgramId==='publicA')).toBe(true)
 expect(pub.outcome).toBe('answer')
 expect(pub.answer).toContain('11 شهرًا')
 expect(pub.answer).toContain('317 ساعة')
 expect(pub.actions.map(a=>a.href)).toEqual(['/apply?program=publicA'])
 expect(pub.answer).not.toContain(stamp(0))
 expect(own.answer).not.toMatch(/317|11 شهر/)
 expect(JSON.stringify(reply)).not.toMatch(/opaque84|HIDDEN|example.invalid/)
 if(dated){
  expect(calendarChecks.length).toBeGreaterThan(1)
  expect(own.outcome).toBe('answer')
  expect(own.answer).toContain(stamp(0))
  expect(reply.answer).not.toContain(stamp(1))
 }else{
  expect(calendarChecks).toEqual([])
  expect(own.outcome).toBe('confirmation_required')
  expect(own.actions).toHaveLength(1)
  expect(own.actions[0].programId).toBe('one')
  expect(own.actions[0].href).toBe('/dashboard?tab=payments&plan=opaque73')
 }
})

const href='/dashboard?tab=payments&plan=opaque73'
const before={role:'STUDENT',name:'fixture',programs,cards:[]}
const remaining={...before,programs:[programs[0]]}
async function named(id:string){
 const title=programs.find(p=>p.id===id)!.title
 const reply=await ask([{...plan,text:'افتحلي صفحة فواتير برنامج '+title+'؟'}],id)
 expect(reply.outcome).toBe('confirmation_required')
 expect(reads).toEqual([])
 expect(calendarChecks).toEqual([])
 const actions=campusPartPresentation(reply.parts,true)[0].actions
 expect(actions).toHaveLength(1)
 expect(actions[0].href).toBe(href)
 return actions[0]
}

// Same opaque URL in two independent admission mappings. Only programme two remains.
for(const id of ['one','two'])test('revalidate the named plan after removing one: '+id,async()=>{
 const offer=await named(id)
 expect(visible(href,before,offer.programId)).toBe(true)
 expect(visible(href,remaining,offer.programId)).toBe(id==='two')
 expect(permits(href,before,remaining,offer.programId)).toBe(id==='two')
 expect(offer.programId).toBe(id)
 expect(permits(href,before,{...before,programs:[...programs].reverse()},offer.programId)).toBe(true)
 expect(permits(href,before,{...before,role:'GUEST'},offer.programId)).toBe(false)
})

test('card changes, legacy evidence and account-level payments',()=>{
 const linked=(programId:string)=>({...before,cards:[{programId,href,title:'fixture',detail:'',label:'plan',desk:'finance'}]})
 expect(permits(href,linked('two'),{...linked('two'),programs:remaining.programs})).toBe(true)
 expect(permits(href,linked('one'),before,'one')).toBe(false)
 expect(permits(href,linked('one'),linked('two'),'one')).toBe(false)
 expect(permits('/dashboard?tab=payments',before,remaining)).toBe(true)
 expect(permits(href,before,before)).toBe(false)
 expect(permits(href,linked('two'),linked('two'),'one')).toBe(false)
})

test('model cannot supply a binding and wire conflicts cannot be collapsed',()=>{
 expect(parseCampusActionRequest('STUDENT','programme',{...plan.action,programId:'one'})).toBeUndefined()
 const action={href,label:'plan',programId:'one'}
 for(const bad of [{...action,href:'/apply'},{...action,programId:' '},{...action,programId:3},{...action,actor:'a'}])
  expect(isCampusReplyActionShape(bad)).toBe(false)
 expect(isCampusReplyActionShape(action)).toBe(true)
 const part={index:1,outcome:'confirmation_required',answer:'fixture',actions:[action,{...action,programId:'two'}]}
 expect(campusPartPresentation([part],true)[0].actions).toEqual([])
})
