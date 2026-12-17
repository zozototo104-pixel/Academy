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
  expect(new Set(cases.map(c => c[0]))).toEqual(new Set(Object.keys(responsibilities)))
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
