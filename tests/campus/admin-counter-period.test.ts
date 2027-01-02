/// <reference types="bun-types" />
import {test,expect} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'

const daily='paymentsSettledToday'
const total='paidTransactions'
const now='قديش عدد العمليات المدفوعة هسا؟'
const day='كم عملية دفع مسددة اليوم؟'
async function select(question:string,field:string,previous?:string,role='ADMIN'){
 const dimensions=field==='unpaidInvoices'?['invoice','unpaid',null]:field==='submittedAdmissionsToday'?['admission_application',null,'today']:['payment','settled',field===daily?'today':'all']
 const raw=JSON.stringify({mode:'tools',decisions:[{index:1,text:question,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',field,counterScope:dimensions}]})
 const r=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'finance-scholarships'}],role,async opts=>{
  opts.validate?.(raw)
  return raw
 },Date.now()+5000,undefined,{question,previous})
 return r.fields.get(1)
}
test('a model cannot invent a civil day for an undated count',async()=>{
 for(const q of [now,'كم عملية دفع مسددة حتى الآن؟','كم عملية مدفوعة حتى اليوم؟','كم عدد العمليات المدفوعة؟'])
  expect(await select(q,daily),q).toBeUndefined()
 expect(await select('كم طلب التحاق وصل؟','submittedAdmissionsToday')).toBeUndefined()
})
test('distinct payment projections preserve the requested period and subject',async()=>{
 expect(await select(now,total)).toBe(total)
 expect(await select('كم عملية دفع مسددة حتى الآن؟',total)).toBe(total)
 expect(await select(day,daily)).toBe(daily)
 expect(await select(day,total)).toBeUndefined()
 expect(await select(now,'unpaidInvoices')).toBeUndefined()
 expect(await select('كم فاتورة غير مسددة؟',total)).toBeUndefined()
 for(const role of ['STUDENT','SUPERVISOR','GUEST'])expect(await select(now,total,undefined,role)).toBeUndefined()
})
test('only a matching previous question can supply the missing day',async()=>{
 expect(await select('طيب قديش؟',daily,day)).toBe(daily)
 expect(await select('طيب قديش؟',total,day)).toBeUndefined()
 expect(await select('طيب قديش؟',daily,day+' و'+now)).toBeUndefined()
 expect(await select('طيب قديش؟',total,now)).toBe(total)
 expect(await select('طيب قديش؟',daily,'كم طلب التحاق وصل اليوم؟')).toBeUndefined()
 expect(await select(now,daily,day)).toBeUndefined()
})
test('POST separates current, today and unpaid predicates without disclosing invoice data',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  globalThis.fetch=async()=>{throw Error('external fetch')}
  const actor={id:'fixture',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'}
  const reads=[]
  const old=new Date('2020-01-01T00:00:00Z')
  const paid=()=>({status:'PAID',paidAt:old,refundClaim:null})
  const rows=[...Array.from({length:5},paid),{...paid(),refundClaim:{id:'private-claim'}},
    {status:'UNPAID'},{status:'UNPAID'},{status:'WAIVED'}]
  assert.equal(rows.filter(row=>row.status==='PAID').length,6)
  mock.module('@/lib/db',()=>({db:{payment:{count:async args=>{
   const where=args.where
   if(where.status==='UNPAID'){assert.deepEqual(args,{where:{status:'UNPAID'}});reads.push('invoice')}
   else if(where.paidAt){
    assert.deepEqual(Object.keys(where).sort(),['paidAt','status'])
    assert.equal(where.status,'PAID')
    assert.ok(where.paidAt.gte instanceof Date&&where.paidAt.lt>where.paidAt.gte)
    reads.push('daily')
   }else{
    assert.deepEqual(args,{where:{status:'PAID',refundClaim:null}})
    reads.push('total')
   }
   return rows.filter(row=>row.status===where.status &&
     (!Object.hasOwn(where,'refundClaim')||row.refundClaim===where.refundClaim) &&
     (!where.paidAt||row.paidAt>=where.paidAt.gte&&row.paidAt<where.paidAt.lt)).length
  }}}}))
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id)
    return {context:{role:actor.role,name:'QA Admin',admin:actor.role==='ADMIN',programs:[],cards:[],staffFacts:{}},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}}))
  let pair
  const invoice=['بدي أعرف الوضع المالي على مستوى الأكاديمية هسا: قديش عدد الفواتير غير المسددة؟','unpaidInvoices',['invoice','unpaid',null]]
  const total=['بشكل منفصل قديش عدد العمليات المدفوعة؟','paidTransactions',['payment','settled','all']]
  const daily=['كم عملية دفع مسددة اليوم؟','paymentsSettledToday',['payment','settled','today']]
  mock.module('@/lib/text-ai',()=>({textAiCompleteJson:async()=>{throw Error('unexpected JSON')},textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    const base={index:1,polarity:'positive',owner:'self',scope:'account'}
    const raw=JSON.stringify({mode:'tools',decisions:pair.map(([text,field,counterScope])=>({...base,text,service:'admin.transactions',field,counterScope}))})
    opts.validate(raw)
    return raw
   }
   const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/STALE ADMIN|QA Admin|qa@example.invalid|بانتظار المعالجة|سُجّل تقديمه اليوم/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const res=await POST(new Request('http://127.0.0.1/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',question})}));assert.equal(res.status,200);return res.json()}
  const {readCampusAdminFields}=await import('./src/lib/campus-admin-facts')
  for(actor.role of ['STUDENT','SUPERVISOR','GUEST']){
   assert.equal((await readCampusAdminFields(['paidTransactions'])).status,'not_accessible')
  }
  assert.deepEqual(reads,[])
  actor.role='ADMIN'
  for(const today of [false,true]){
   // Move one eligible and one claimed payment into the current day.
   // All PAID = 6, campus total = 5, settled today = 0 then 2.
   if(today)rows[0].paidAt=rows[5].paidAt=new Date()
  for(pair of [[invoice,[total[0],...daily.slice(1)]],[invoice,total],[daily,total]]){
   reads.length=0
   const reply=await ask(pair.map(x=>x[0]).join(' و')+' بس العددين، بدون أسماء أو أرقام فواتير.')
   const wrong=pair[1]!==total
   console.error({reads,parts:reply.parts?.map(p=>p.outcome)})
   assert.deepEqual(reads.slice().sort(),[...Array(3).fill(pair[0]===invoice?'invoice':'daily'),...Array(wrong?0:3).fill('total')].sort())
   assert.equal(reply.parts[0].outcome,'answer')
   assert.match(reply.parts[0].answer,pair[0]===invoice?/2 فاتورة/:today?/2 دفعة/:/0 دفعة/)
   if(wrong)assert.equal(reply.parts[1].outcome,'clarify')
   else assert.match(reply.parts[1].answer,/5 عملية/)
   assert.doesNotMatch(JSON.stringify(reply),/qa@example.invalid|QA Admin|fixture|private-claim/)
   assert.deepEqual(reply.actions,[])
  }
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
