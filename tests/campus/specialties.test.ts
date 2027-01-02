import { test, expect } from 'bun:test'
import { answerCampusQuestion, type Question } from '../../src/lib/campus-talk'
import { responsibilities } from '../../src/lib/campus-specialties'

const cases: [Question['desk'], string, string][] = [
  ['reception','وين المالية؟','where'],
  ['admissions-officer','بدي أقدم طلب التحاق ببرنامج علم النفس','register'],
  ['finance-scholarships','كيف أقدم على منحة؟','scholarship'],
  ['finance-scholarships','بدي أدفع رسوم التسجيل','pay'],
  ['academic-supervisor','كيف أسلم واجبي؟','progress'],
  ['advisor','بدي أحجز موعد مع مشرفي','contact'],
  ['lecturer','متى محاضرتي؟','lecture'],
  ['exams-appeals','بدي أعترض على درجتي','appeal'],
  ['research','شو نتيجة بحثي؟','research'],
  ['research','كيف أتحقق من صحة الشهادة؟','certificates'],
  ['support','كيف أفعل حسابي؟','login'],
  ['administration','قدمت شكوى وما حدا رد','escalate'],
]
const guest = { programs: [], cards: [], name: '' }
for (const [desk,question,intent] of cases) test(desk + ' • ' + question, () => {
  const answer = answerCampusQuestion({ desk, question }, guest)!
  expect(answer.intent).toBe(intent)
  expect(answer.answer.length).toBeGreaterThan(40)
})
test('cover every specialty and retain the grant verification context', () => {
  expect([...new Set<string>(cases.map(c => c[0]))].sort()).toEqual(Object.keys(responsibilities).sort())
  const reply = answerCampusQuestion({desk:'finance-scholarships',question:'شو بصير بعد التحقق؟'},guest,'كيف أقدم على منحة؟')!
  expect(reply.intent).toBe('scholarship')
  expect(reply.answer).toContain('اعتماد الإدارة')
})
test('private dialogue cannot be sent to an external compatible server or redirected', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const config={AI_AGENT_BASE_URL:'https://external.invalid',AI_AGENT_PROVIDER:'LOCAL_OPENAI'}
    mock.module('@/lib/db',()=>({db:{setting:{findUnique:async({where})=>({value:config[where.key]||''})}}}))
    mock.module('@/lib/secret-crypto',()=>({unsealSettingSecret:s=>s}))
    let calls=0
    global.fetch=async (url,opts)=>{
      calls++
      assert.equal(opts.redirect,'error')
      return Response.json({choices:[{message:{content:'ok'}}]})
    }
    const {localChatComplete}=await import('./src/lib/open-source-llm')
    const run=()=>localChatComplete({loopbackOnly:true,messages:[{role:'user',content:'private'}]})
    await assert.rejects(run(),/NOT_ON_HOST/)
    assert.equal(calls,0)
    config.AI_AGENT_BASE_URL='http://127.0.0.1:11434'
    assert.equal(await run(),'ok')
    assert.equal(calls,1)
  `])
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('lecturer explains an approved lesson and asks before choosing between similar titles', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const item={kind:'unit',title:'التعلم النشط',programTitle:'التربية',semester:1,
      readable:true,downloadable:false,excerpts:['مشاركة الطلاب في بناء المعرفة']}
    let items=[item], sent=''
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{sent=JSON.stringify(opts);
      if(opts.system.includes('مخطط دلالي'))return JSON.stringify({tools:[{name:'library.explain'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(/أي جزء/.test(opts.history[0].text))return 'أي وحدة تقصد؟ حدّد الفصل '+tokens.join(' ')+' حتى أشرحها لك.'
      return 'في الوحدة المطابقة '+tokens.join(' ')+'، مثال تطبيقي من الصف: جرّب بنفسك ثم قارن نتيجتك.'}}))
    const {answerCampusQuestion}=await import('./src/lib/campus-talk')
    const {composeCampusReply,libraryToTypedFacts}=await import('./src/lib/campus-agent')
    const q={desk:'lecturer',programId:'p',question:'اشرحلي وحدة التعلم النشط بلهجتي'}
    const answer=answerCampusQuestion(q,{name:'student',programs:[{id:'p'}],cards:[]})
    assert.equal(answer.intent,'lesson')
    const explain=()=>composeCampusReply(q,answer,undefined,{toolExecutor:async plan=>
      libraryToTypedFacts({status:'ok',mode:'explain',libraryEntitled:true,truncated:false,items},plan)})
    const reply=await explain()
    assert.match(reply.answer,/التعلم النشط/)
    assert.match(reply.answer,/مثال تطبيقي/)
    // AI-first: the asker's own question reaches composition verbatim;
    // the approved excerpt itself stays behind its token.
    assert.match(sent,/اشرحلي وحدة التعلم النشط بلهجتي/)
    assert.doesNotMatch(sent,/مشاركة الطلاب/)
    assert.match(sent,/عربية محكية بسيطة/)
    items=[{...item,excerpts:[]},{...item,semester:2,excerpts:[]}]
    assert.match((await explain()).answer,/أي وحدة/)
  `])
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
test('research guidance distinguishes methodology from tracking', () => {
  const reply = answerCampusQuestion({desk:'research',question:'كيف أكتب خطة البحث والمراجع؟'},guest)!
  expect(reply.answer).toContain('العيّنة')
  expect(reply.answer).not.toContain('آخر تسليم')
})

test('account verification, seat fee and tuition are distinct', () => {
  const ask = (question:string) => answerCampusQuestion({desk:'reception',question},guest)!.answer
  expect(ask('بدي تسجيل دخول جديد')).toContain('رابط التفعيل')
  expect(ask('كيف أسجل ببرنامج؟')).toContain('رمز تأكيد الحساب')
  const grant = ask('منحة رسوم حجز المقعد شو بتغطي؟')
  expect(grant).toContain('كود المنحة')
  expect(grant).toContain('تغطي الاثنين')
  expect(grant).toContain('يبقى البند الآخر')
})

test('exams use the actual platform controls and distinguish missed windows from grade appeals', () => {
  const ask = (question:string) => answerCampusQuestion({desk:'reception',question},guest)!.answer
  expect(ask('وين أروح لما بدي أختبر؟')).toContain('تسليم وتصحيح آلي')
  expect(ask('كيف أقدم امتحان الفصل الثاني؟')).toContain('جاهز للامتحان')
  expect(ask('كيف أرفع نتيجتي للاعتماد؟')).toContain('صفرًا')
  expect(ask('انتهى موعد اختبار الوحدة')).toContain('التماس إعادة فتح الامتحان')
  expect(ask('بدي أعيد امتحان الفصل')).toContain('تجديد الفصل')
  expect(ask('بدي أعترض على درجتي')).toContain('نتائج الامتحانات والاعتراضات')
})
