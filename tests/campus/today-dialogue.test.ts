import {test} from 'bun:test'
import assert from 'node:assert/strict'
import {agendaFacts, asksPersonalAgenda} from '../../src/lib/campus-today-dialogue'

const checkedAt = '2026-01-01T00:00:00Z'
const base = {kind:'assignment', title:'بحث', resourceId:'secret-key', programId:'p1',
  programTitle:'علوم', dueAt:'2026-01-01T01:00:00Z'}
const read = (tasks:unknown[]) => async () => Response.json({checkedAt,accountId:'secret-account',tasks})

test('personal agenda variants are distinct from public, negated, third party and compound requests', () => {
  for (const q of ['شو عليّ اليوم؟','شو ضايل علي اليوم','إيش عندي اليوم','اليوم شو علي','ما المطلوب مني اليوم؟',
    'شو لازم أعمل اليوم','مهامي اليوم','ورجيني جدولي اليوم','شو علي اليووم','ماذا عليّ اليوم؟','شو ضايل عليا؟','شو باقي علي؟','ما المطلوب مني؟','مهامي']) {
    assert.ok(asksPersonalAgenda(q),q)
  }
  for (const q of ['شو وضع المقر اليوم؟','شو عليه اليوم','ما بدي مهامي اليوم','امتحاني اليوم؟',
    'شو علي اليوم وكم دفعت','شو علي اليوم بدون الفواتير','مهام أحمد اليوم','شو ضايل على أحمد؟','شو ضايل عليا واجبات؟']) assert.equal(asksPersonalAgenda(q),false,q)
})

test('semantic agenda generalizes task, obligation, ownership and nearby time without accepting another domain', () => {
  for(const q of ['ايش المفروض انجز هسا؟','ماذا يلزمني اتمم اليوم؟','اعطيني اولوياتي اليوم','رتبلي اجندتي','شو مطلوب مني هاليوم؟','شو لازم انهي قبل نهاية اليوم؟','شو المطلوب مني هالنهار؟','شو الشغل اللي علي اخلصه هلا','ايه اللي مفروض اكمله اليوم','شو لازم اخلصه','شو لازم اعمل'])
    assert.ok(asksPersonalAgenda(q),q)
  for(const q of ['مهام غيري اليوم','شو المطلوب من احمد اليوم','شو لازم ادفع اليوم','شو لازم اخلص واجبات اليوم','لا تعرض اولوياتي','موعد الطالب اليوم','شو المطلوب مني بالمؤتمر'])assert.equal(asksPersonalAgenda(q),false,q)
})

test('five independent reads of the same agenda preserve changes and do not export identifiers', async () => {
  const cases = [[],[base],[{...base,kind:'payment',title:'رسوم',dueAt:null}],
    [{...base,kind:'exam',title:'اختبار'}],[{...base,kind:'grading',title:'تصحيح'}]]
  const replies = new Set<string>()
  for (const [index,tasks] of cases.entries()) {
    const facts = await agendaFacts(async () => Response.json({checkedAt,accountId:'secret-'+index,tasks}))
    assert.equal(facts[0].type, index ? 'today_task' : 'today_empty')
    if (index) assert.ok(facts[0].value.includes(tasks[0].title))
    assert.ok(!JSON.stringify(facts).includes('secret-'))
    replies.add(facts[0].value)
  }
  assert.equal(replies.size,5)
})

test('a selected program cannot inherit personal invites or same-name programs', async () => {
  const tasks = [base,{...base,programId:'p2',title:'مختلف'},
    {...base,scope:'general',kind:'meeting',title:'خاص',dueAt:'2026-01-01T00:05:00Z'}]
  const facts = await agendaFacts(read(tasks),'p1')
  assert.equal(facts.length,1)
  assert.match(facts[0].value,/بحث/)
  assert.equal((await agendaFacts(read(tasks),'p3'))[0].type,'today_empty')
})

test('a failed read or malformed type cannot become an empty agenda', async () => {
  for (const status of [401,403]) assert.equal((await agendaFacts(async()=>new Response(null,{status})))[0].type,'today_access')
  for (const status of [429,503]) await assert.rejects(agendaFacts(async()=>new Response(null,{status})))
  await assert.rejects(agendaFacts(read([{...base,kind:['exam']}])))
  await assert.rejects(agendaFacts(read([{...base,kind:{}}])))
})

test('agenda follow-ups stay local to the last topic and compound requests respect refusals',async()=>{
  const {agendaIntent}=await import('../../src/lib/campus-today-dialogue')
  assert.equal(agendaIntent('شو علي اليوم وكم دفعت؟'), 'compound')
  assert.equal(agendaIntent('كم دفعت، وشو علي اليوم؟'), 'compound')
  assert.equal(agendaIntent('شو علي اليوم بدون الفواتير؟'), undefined)
  assert.equal(agendaIntent('شو علي اليوم، ما بدي الفواتير'), undefined)
  assert.equal(agendaIntent('ما بدي أعرف، شو علي اليوم'), undefined)
  assert.equal(agendaIntent('طيب شو بقي؟',['شو علي اليوم؟']), 'refresh')
  assert.equal(agendaIntent('طيب شو بقي؟',['شو علي اليوم؟','كم دفعت؟']), undefined)
  assert.equal(agendaIntent('شو علي اليوم؟',['كم دفعت؟']), 'personal')
  assert.equal(agendaIntent('شو علي اليوم، للطالب الثاني؟'), undefined)
  assert.equal(agendaIntent('شو بقي؟'), undefined)
})
