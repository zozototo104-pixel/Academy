import { expect,test } from 'bun:test'

test('local semantic selection for novel public phrasing binds the same official procedure with closed data and no private or negated access',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  const context={role:'GUEST',name:null,programs:[],cards:[]}
  const binding={role:'GUEST',actorId:null,enrolled:[],admissions:[],publicProgramIds:[]}
  let composition=0,understanding=0,enabled=true,profileMode='configured'
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>profileMode==='default'?undefined:profileMode==='malformed'?{}:({ai:enabled,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{assert.equal(user,null);assert.deepEqual(services,['admissions.application_help']);return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>null,getCurrentUser:async()=>null}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    understanding++
    const input=JSON.parse(opts.history[0].text),question=input.question
    assert.equal(input.askerRole,'GUEST')
    if(question==='بدي اسجل والتماس امتحان')return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[
      {index:1,text:'بدي اسجل',polarity:'positive',owner:'public',service:'admissions.application_help',confidence:0.95},
      {index:1,text:'التماس امتحان',polarity:'unknown',owner:'unknown',confidence:0.95}]})
    if(positives.includes(question))return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'positive',owner:'public',service:'admissions.application_help',confidence:0.95}]})
    return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown',confidence:0.95}]})
   }
   const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/اسم خاص|هشاشة|٣٤٥٦٧٨|qa@example.invalid|STALE RAW|لو سمحت/)
   assert.ok(!opts.system.includes('اختر الخدمة العامة الرسمية'),'no model before official source')
   composition++;const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.equal(frames.length,1);assert.match(frames[0][4],/admission_help/)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'تقدر تبدأ من هنا '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const r=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}));assert.equal(r.status,200);return r.json()}
  const positives=['بدي اسجل','حابب انضم','ناوي انتسب','شو متطلبات المرفقات','مش عارف كيف ابلش التسجيل','ممكن تدلني ع طريقة تقديم طلب جديد','مرحبا حاب أسجل عندكم شو أعمل','شو شروط القبول والتسجيل','مش فاهم شو الورق المطلوب']
  for(const phrase of positives){
   const answer=await ask(phrase);assert.equal(answer.source,'ai',JSON.stringify(answer));assert.ok(answer.parts.flatMap(p=>p.actions||[]).some(a=>a.href==='/apply'))
  }
  assert.equal(composition,positives.length)
  for(const q of ['انا بدي ما اسجل','شو حال فاتورتي','بدي اقدم طلب لزميلي','شو الطقس اليوم','شو حساب الطالب الآخر','بدي اسجل ٣٤٥٦٧٨','بدي اسجل qa@example.invalid','ما حابب اسجل','شكرا ما حابب اسجل','تمام ما بدي اسجل','عفوا لن اقدم طلب','حبيبي ما تفتح طلب التسجيل','بدي اسجل للمؤتمر','وين بسجل لبطولة كرة قدم','وين بسجل بطولة كرة قدم','مسابقة الشطرنج وين بسجل','وين بسجل عن مسابقة','كيف اقدم طلب تأشيرة','بدي وثائق برنامج المؤتمر','اريد الا اسجل','لن اقدم طلب','عدم تقديم طلب','قررت ما اقدم طلب','شو حالة طلب التحاق']){const x=await ask(q);assert.equal(composition,positives.length,q);assert.notEqual(x.source,'ai')}
  const mixed=await ask('بدي اسجل والتماس امتحان');assert.equal(composition,positives.length+1);assert.ok((mixed.parts||[]).flatMap(p=>p.actions||[]).every(a=>a.href==='/apply'));assert.ok((mixed.parts||[]).some(p=>p.outcome==='clarify'||p.outcome==='denied'),JSON.stringify(mixed))
  enabled=false;await ask('بدي اسجل');assert.equal(composition,positives.length+1)
  profileMode='malformed';await ask('بدي اسجل');assert.equal(composition,positives.length+1)
  profileMode='default';const defaulted=await ask('حابب انضم');assert.equal(composition,positives.length+2);assert.equal(defaulted.source,'ai');assert.ok(defaulted.parts.flatMap(p=>p.actions||[]).some(a=>a.href==='/apply'))
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0) console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
