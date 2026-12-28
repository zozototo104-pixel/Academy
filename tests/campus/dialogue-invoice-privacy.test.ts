import {expect,test} from 'bun:test'
import {financeFactsToTypedFacts, type CampusFinanceRead} from '@/lib/campus-agent'

const read: CampusFinanceRead = {status:'ok',scope:'program',truncated:false,invoices:[
  {invoiceNo:'INV-2026-7777',programId:'a',programTitle:null,purpose:'TUITION',
    paymentStatus:'UNPAID',proofStatus:null,refundStatus:null,amountCents:45600,currency:'USD'},
]}
const project=(question:string, privacyText?:string)=>financeFactsToTypedFacts(read,
  {tools:[{name:'finance.invoices'}],excluded:[],strictSource:true},
  {field:'current_invoice',question,privacyText})[0].value

for(const question of [
  'شو قيمة فاتورتي للبرنامج الحالي بدون رقم الفاتورة، وما بدي تفاصيل علاماتي؟',
  'بدي حالة الدفع بلا ذكر أرقام الفواتير',
  'كم مبلغ فاتورتي من دون رقم الفاتورة؟',
  'كم مبلغ فاتورتي دون ذكر رقم الفاتورة؟',
  'كم مبلغ فاتورتي مِنْ دُونِ رقمها؟',
  'كم المبلغ؟ لا تعرض رقمها',
  'ما تعرض رقم الفاتورة',
  'ما بدي رقم فاتورتي',
  'لا تعرض رقم الفاتورة',
  'شو قيمة فاتورتي بدون رقمها؟',
  'احكيلي عن فاتورتي من غير ما تذكر رقمها',
]){
  test(question,()=>{
    const value=project(question)
    expect(value).toContain('456.00 USD')
    expect(value).not.toContain('INV-2026-7777')
  })
}
for(const question of ['ما رقم الفاتورة؟','ما رقم فاتورتي؟','ما هو رقم الفاتورة؟',
  'وما رقمها؟','ما رقم الفاتورة بدون رقم الطالب؟']){
  test(question,()=>expect(project(question)).toContain('INV-2026-7777'))
}
test('a sibling pronoun cannot suppress the invoice, but its own trailing restriction is retained',()=>{
  const local='اعرض رقم الفاتورة'
  expect(project(local,local+'، واحكيلي عن معاملتي بدون رقمها')).toContain('INV-2026-7777')
  expect(project('كم قيمة فاتورتي','كم قيمة فاتورتي؟ لا تعرض رقمها')).not.toContain('INV-2026-7777')
  expect(project('كم قيمة فاتورتي','كم قيمة فاتورتي وحالة الطلب؟ بدون رقم الفاتورة')).not.toContain('INV-2026-7777')
})
test('an unrelated exclusion does not erase a requested invoice reference',()=>{
  expect(project('اعرض رقم الفاتورة بدون رقم الطالب')).toContain('INV-2026-7777')
  expect(project('اعرض رقم الفاتورة بدون أسماء')).toContain('INV-2026-7777')
  expect(project('اعرض رقم الفاتورة من دون رقم الطالب')).toContain('INV-2026-7777')
  expect(project('اعرض رقم الفاتورة دون ذكر رقم الطالب')).toContain('INV-2026-7777')
})

test('talk POST hides identifiers across programme switches and rejects same-price invoice substitution',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',String.raw`
globalThis.fetch=async()=>{throw Error('offline')}

    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const programs=[{id:'p1',title:'القيادة الإدارية',state:'active'},
      {id:'p2',title:'إدارة المشاريع',state:'active'}, {id:'p3',title:'إدارة الجودة',state:'active'}]
    const cards=[]
    const context={role:'STUDENT',name:'QA',programs,cards,grantStatus:'verified'}
    let targets=[], rotate=false
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_r,q,prev)=>{
      const {answerCampusQuestion}=await import('./src/lib/campus-talk')
      return {context,reply:answerCampusQuestion(q,context,prev)}
    }}))
    mock.module('@/lib/auth',()=>{const user={id:'student-qa',role:'STUDENT',status:'ACTIVE',
      email:'student@example.test',emailVerifiedAt:new Date()}
      return {getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}})
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>({id:'student-qa',role:'STUDENT',status:'ACTIVE'}),
      libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0)
      return {context:{...context,programs:programs.map(pr=>({...pr,study:true,supervisor:null})),staffFacts:{}},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:['p1','p2','p3','p4'],
          enrolled:programs.map(pr=>({programId:pr.id,enrollmentId:'e-'+pr.id})),
          admissions:programs.map(pr=>({programId:pr.id,admissionId:'a-'+pr.id})),certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>{
      targets.push(programId);return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:rotate && targets.length>1?'HIDDEN-999':'HIDDEN-998',programId,purpose:'TUITION',paymentStatus:'UNPAID',proofStatus:null,amountCents:programId==='p1'?12300:45600,currency:'USD',refundStatus:null}]}
    }}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,owner='self')=>({index:1,text,polarity:'positive',owner,service,confidence:0.95})
        const [a,b]=q.replace(/؟$/, '').split('، و')
        const decisions=[{...d(a,'finance.invoices'),parameters:{field:'current_invoice',programmeRef:'selected'}},{index:1,text:b,polarity:'negative',owner:'self',scope:'programme'}]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions})
      }
      assert.doesNotMatch(JSON.stringify(opts.history),/HIDDEN|student-qa/)
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),
        text:'من المصدر '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')}))})
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من المصدر '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,programId='p1')=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',question,programId})}));assert.equal(res.status,200);return res.json()}

for(const id of ['p2','p1','p2']){
 targets=[]
 const r=await ask('شو قيمة فاتورتي للبرنامج الحالي بدون رقم الفاتورة، وما بدي تفاصيل علاماتي؟',id)
 assert.ok(targets.length>0&&targets.every(x=>x===id))
 assert.match(r.answer,id==='p1'?/123\.00/:/456\.00/)
 assert.doesNotMatch(r.answer,/HIDDEN|student-qa|e-p[12]|QA/)
 assert.doesNotMatch(r.answer,id==='p1'?/456/:/123/)
}
for(const q of ['ما رقم فاتورتي للبرنامج الحالي، وما بدي رقم الطالب؟',
                'ما رقم الفاتورة للبرنامج الحالي، وما بدي تفاصيل المعاملة بدون رقمها؟']){
 targets=[]
 const positive=await ask(q,'p1')
 assert.ok(targets.length>0&&targets.every(x=>x==='p1'))
 assert.match(positive.answer,/HIDDEN-998/)
}
rotate=true
targets=[]
const stale=await ask('كم قيمة فاتورتي للبرنامج الحالي بلا ذكر رقمها، وما بدي درجاتي؟','p1')
assert.ok(targets.length>=2)
assert.equal(stale.outcome,'unavailable')
assert.doesNotMatch(stale.answer,/HIDDEN|123|456/)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode!==0)console.error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
