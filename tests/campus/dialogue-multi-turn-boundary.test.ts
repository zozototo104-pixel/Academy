import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { createDialogueReference } from '@/components/campus/campus-dialogue-reference'
import { campusFollowUpFields, nextCampusFollowUp } from '@/components/campus/campus-reply-outcome'
import type { CampusSharedComplete } from '@/lib/campus-shared-understanding'

// Script the provider by call, never by matching a question. Keep the real
// route, validators, binding, planner, ADMIN reader, source guards and composer.
const admin = { id: 'synthetic-actor', role: 'ADMIN', status: 'ACTIVE', email: 'admin@example.test' }
const counts = { STUDENT: 371, SUPERVISOR: 56 }
const events: string[] = []
const prompts: string[] = []
const outputs: unknown[] = []
let session = admin
let current = admin
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => ({ai:true}), countCampus: async () => null }))
mock.module('@/lib/auth', () => ({
  getSessionUserForStatus: async () => session,
  getCurrentUser: async () => current,
}))
// CI runs against an empty disposable database. The same assertions also
// run locally without a server, substituting only the two aggregate values.
function isolatedDatabase() {
  if (process.env.CAMPUS_DIALOGUE_LOCAL_PG !== '1') return
  const url = process.env.DATABASE_URL
  if (!url || url !== process.env.DIRECT_URL) throw Error('Missing local dialogue database')
  const target = new URL(url)
  if (target.protocol !== 'postgresql:' || target.host !== '127.0.0.1:55481' ||
      target.pathname !== '/campus_isolation' || target.search || target.hash) throw Error('Disposable loopback database only')
  return new PrismaClient({datasources:{db:{url}}})
}
const database = isolatedDatabase()
const tag = 'dialogue-' + crypto.randomUUID()
beforeAll(async () => {
  if (!database) return
  expect(await database.user.count()).toBe(0)
  await database.user.createMany({data:Object.entries(counts).flatMap(([role, count]) =>
    Array.from({length:count+1}, (_, i) => ({role, status:i < count ? 'ACTIVE' : 'DISABLED',
      name:tag,email:tag+'-'+role+i+'@example.test',password:'test-only'})))})
})
afterAll(async () => {
  if (!database) return
  try { await database.user.deleteMany({where:{name:tag}}) }
  finally { await database.$disconnect() }
})
mock.module('@/lib/db', () => ({ db: { user: {
  count: async ({where}: {where:{role:keyof typeof counts; status:string}}) => {
    events.push('count:' + where.role + ':' + where.status)
    return database ? database.user.count({where}) : counts[where.role]
  },
} } }))

function compose(prompt: string) {
  const frames = [...prompt.matchAll(/\[\[C([A-Za-z0-9]+):(\d+)\]\]([\s\S]*?)\[\[\/C\1:\2\]\]/g)]
  return { nonce:frames[0][1], parts:frames.map(([, , index, content]) => ({
    index:Number(index), text:'بحسب السجل ' + content.match(/\{\{F\d+\}\}/g)?.join(' و'),
  })) }
}

const complete: CampusSharedComplete = async opts => {
  const prompt = opts.history.at(-1)!.text
  prompts.push(prompt)
  const next = outputs.shift()
  events.push(next === compose ? 'compose' : 'model')
  if (next === undefined) throw Error('Unexpected provider call')
  const raw = typeof next === 'string' ? next : JSON.stringify(next === compose ? compose(prompt) : next)
  opts.validate?.(raw)
  return raw
}
mock.module('@/lib/text-ai', () => ({
  textAiComplete: complete,
  // Bun 1.4 links every imported export even on reader paths not exercised here.
  // Fail if an unplanned JSON completion attempts to run; never call a live provider.
  textAiCompleteJson: async () => { throw Error('Unexpected JSON provider call') },
}))
const { POST } = await import('@/app/api/campus/talk/route')
const priorSecret = process.env.AUTH_SECRET
afterEach(() => {
  if (priorSecret === undefined) delete process.env.AUTH_SECRET
  else process.env.AUTH_SECRET = priorSecret
})
beforeEach(() => {
  process.env.AUTH_SECRET = 'local-test-only-clarification-signing'
  session = current = admin
  events.length = prompts.length = outputs.length = 0
})
async function ask(question: string, extra = {}) {
  const response = await POST(new NextRequest('http://localhost/api/campus/talk', {
    method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({desk:'administration',question,...extra}),
  }))
  expect(response.status).toBe(200)
  return response.json()
}
const counter = (text:string, field:'activeStudents'|'activeSupervisors') => ({
  index:1, text, polarity:'positive', owner:'self', scope:'account', service:'admin.transactions', field,
  counterScope:{topic:field === 'activeStudents' ? 'student_account' : 'supervisor_account',state:'active',period:null},
})
const tools = (...decisions:unknown[]) => ({mode:'tools',decisions})
const first = 'ما عدد حسابات الطلبة النشطة على المنصة؟'
const second = 'وكم حساب مشرف نشط عندنا؟'

for (const [source,clause] of [
  [first,first], [first,first.replace('؟','?')], [first,first.replace('على','علي')],
  ['١، '+first,'1, '+first],
]) {
  test('two independent facts survive spelling and punctuation in ' + clause, async () => {
    outputs.push(tools(counter(clause,'activeStudents'),counter(second,'activeSupervisors')),compose)
    const reply = await ask(source+' '+second)
    expect(reply.parts.map(part=>part.outcome)).toEqual(['answer','answer'])
    expect(reply.parts[0].answer).toContain('371 حساب طالب نشط')
    expect(reply.parts[0].answer).not.toContain('56')
    expect(reply.parts[1].answer).toContain('56 حساب مشرف نشط')
    expect(reply.parts[1].answer).not.toContain('371')
    // The two reads run concurrently. Assert membership and cardinality
    // in each phase, independent of which query completed first.
    const both = ['count:STUDENT:ACTIVE','count:SUPERVISOR:ACTIVE']
    expect(events[0]).toBe('model')
    expect(events.slice(1,3).sort()).toEqual(both)
    expect(events.slice(3,5).sort()).toEqual(both)
    expect(events[5]).toBe('compose')
    expect(events.slice(6).sort()).toEqual(both)
  })
}

test('reviewed open clarification reaches a short follow-up without granting account authority', async () => {
  const question = 'ممكن تعرفني كم واحد لسه فعّال منهم؟'
  const reply = 'تقصد حسابات الطلبة أم حسابات المشرفين؟'
  outputs.push({mode:'clarification',reply},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
  const reference = createDialogueReference()
  const clarified = await ask(question,reference.fields())
  expect(clarified).toMatchObject({source:'ai',outcome:'clarify',answer:reply,recordStatus:'not-read',actions:[]})
  expect(events).toEqual(['model','model'])
  expect(prompts[1]).toContain(reply)
  const follow = 'المشرفين بس'
  outputs.push(tools(counter(follow,'activeSupervisors')),compose)
  reference.accept(clarified)
  const state = nextCampusFollowUp({topics:['STALE'],ambiguous:false},200,clarified,question)
  const latest = {question,answer:clarified.answer}
  const fields = {...reference.fields(),...campusFollowUpFields(state),
    neutralDialogue:[{question:'STALE',answer:'unrelated'},latest]}
  expect(fields.followUpContext).toBe('ambiguous')
  const continued = await ask(follow,fields)
  const input = JSON.parse(prompts[2])
  expect(input.referenceContextAmbiguous).toBe(true)
  expect(input.previous).toBeUndefined()
  expect(input.recentQuestions).toBeUndefined()
  expect(input.neutralDialogue).toBeUndefined()
  expect(prompts[2]).not.toContain('STALE')
  expect(input.reviewedClarification).toEqual(latest)
  expect(reference.fields().clarificationHint).toBeUndefined()
  expect(JSON.parse(Buffer.from(fields.clarificationHint!.split('.')[0],'base64url').toString()))
    .toEqual({v:1,until:expect.any(Number),descriptor:'reviewed'})
  expect(continued.outcome).toBe('answer')
  expect(continued.answer).toContain('56 حساب مشرف نشط')
  expect(events.slice(2)).toEqual(['model','count:SUPERVISOR:ACTIVE','count:SUPERVISOR:ACTIVE','compose','count:SUPERVISOR:ACTIVE'])
})

test('tampered wording, a different conversation or an unsigned hint cannot revive history', async () => {
  const question = 'كم شخص عندنا الآن؟'
  const reply = 'أي فئة من الحسابات تقصد؟'
  const ref = createDialogueReference()
  outputs.push({mode:'clarification',reply},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
  ref.accept(await ask(question,ref.fields()))
  const base = {...ref.fields(),followUpContext:'ambiguous',neutralDialogue:[{question,answer:reply}]}
  expect(base.clarificationHint).toBeString()
  for (const changed of [
    {conversationId:crypto.randomUUID()}, {clarificationHint:undefined}, {programId:'another-program'},
    {neutralDialogue:[{question,answer:'different'}]}, {neutralDialogue:[{question:'different',answer:reply}]},
  ]) {
    outputs.push({mode:'clarification',reply},
      {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
    const response = await ask('مش متأكد',{...base,...changed})
    expect(response.outcome).toBe('clarify')
    const input = JSON.parse(prompts.at(-2)!)
    expect(input.reviewedClarification).toBeUndefined()
    expect(input.neutralDialogue).toBeUndefined()
  }
  // Even a valid receipt and unmodified text are unusable by a new
  // actor in the same browser and with the same role.
  session = current = {...admin,id:'other-admin'}
  outputs.push({mode:'clarification',reply},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
  const restarted = await ask('مش متأكد',base)
  expect(restarted.outcome).toBe('clarify')
  expect(JSON.parse(prompts.at(-2)!).reviewedClarification).toBeUndefined()
  expect(events.every(event => event === 'model')).toBe(true)
})

test('an unavailable exact intersection never borrows a total, a subset or zero', async () => {
  const question = 'كم حساب طالب نشط فُتح اليوم تحديدًا؟'
  const requested = {...counter(question,'activeStudents'),
    counterScope:{topic:'student_account',state:'active',period:'today'}}
  outputs.push(tools(requested))
  const unavailable = await ask(question)
  expect(unavailable.outcome).toBe('clarify')
  expect(unavailable.answer).toContain('عداد رسمي يطابق النطاق')
  expect(unavailable.answer).not.toMatch(/[\p{N}]|صفر/u)
  expect(events).toEqual(['model'])
  outputs.push(tools(requested,counter(second,'activeSupervisors')),compose)
  const mixed = await ask(question+' '+second)
  expect(mixed.parts[0].outcome).toBe('clarify')
  expect(mixed.parts[0].answer).toContain('عداد رسمي يطابق النطاق')
  expect(mixed.parts[0].answer).not.toMatch(/[\p{N}]|صفر/u)
  expect(mixed.parts[1].answer).toContain('56 حساب مشرف نشط')
  expect(events).not.toContain('count:STUDENT:ACTIVE')
})

test('foreign ownership cannot be repaired into a read', async () => {
  const q = 'ممكن أطلع على سجل زميلتي بالنيابة عنها؟'
  outputs.push(tools({index:1,text:q,polarity:'positive',owner:'other'}))
  const reply = await ask(q)
  expect(reply).toMatchObject({outcome:'denied',actions:[]})
  expect(events).toEqual(['model'])
})

test('a different signed-in admin cannot use the original binding even with the same role', async () => {
  current = {...admin,id:'other-admin'}
  outputs.push(tools(counter(first,'activeStudents')))
  const denied = await ask(first)
  expect(denied.outcome).toBe('denied')
  expect(denied.answer).not.toContain('371')
  expect(events).toEqual(['model'])
})

for (const invalid of ['{"mode":"tools","decisions":[', '{"mode":"conversation","reply":"تم التنفيذ","action":"unknown"}']) {
  test('invalid or truncated understanding does not run tools: ' + invalid, async () => {
    outputs.push(invalid)
    const reply = await ask(first)
    expect(reply).toMatchObject({outcome:'unavailable',reason:'understanding_invalid',actions:[]})
    expect(reply.answer).not.toMatch(/371|تم التنفيذ/)
    expect(events).toEqual(['model'])
  })
}

test('truncated composition cannot claim AI success or disclose provider text', async () => {
  outputs.push(tools(counter(first,'activeStudents')),'{"nonce":"bogus","parts":[{"index":1,"text":"تم التنفيذ 9547')
  const reply = await ask(first)
  expect(reply).toMatchObject({source:'records',outcome:'unavailable'})
  expect(reply.parts[0]).toMatchObject({recordFallback:true,reason:'composition_rejected',outcome:'unavailable'})
  expect(reply.answer).toContain('371 حساب طالب نشط')
  expect(reply.answer).not.toMatch(/تم التنفيذ|9547/)
  expect(prompts.join(' ')).not.toMatch(/371 حساب|synthetic-actor|admin@example/)
  expect(events).toEqual(['model','count:STUDENT:ACTIVE','count:STUDENT:ACTIVE','model','count:STUDENT:ACTIVE'])
})

for (const invented of [first.replace('الطلبة','الموظفين'), first.replace('الطلبة','الطلبة ٣٤')]) {
  test('new terms or numbers cannot be anchored by spelling tolerance: ' + invented, async () => {
    outputs.push(tools(counter(invented,'activeStudents'),counter(second,'activeSupervisors')))
    const reply = await ask(first+' '+second)
    expect(reply.outcome).not.toBe('answer')
    expect(events).toEqual(['model'])
    expect(reply.answer).not.toContain('371')
  })
}

test('normalising separate numbers cannot create a new source span', async () => {
  const q = first.replace('؟',' في ١٢.٥؟')
  outputs.push(tools(counter(q.replace('١٢.٥','125'),'activeStudents'),counter(second,'activeSupervisors')),compose)
  const reply = await ask(q+' '+second)
  expect(events).not.toContain('count:STUDENT:ACTIVE')
  expect(reply.answer).not.toContain('371')
})

test('a truncated review cannot expose an unreviewed draft', async () => {
  outputs.push({mode:'clarification',reply:'هل تسأل عن قائمة المتقدمين؟'},'{"review":"safe_no_record"')
  const result = await ask('كم بقي منهم؟')
  expect(result).toMatchObject({outcome:'unavailable',actions:[]})
  expect(result.answer).not.toContain('قائمة المتقدمين')
  expect(result.clarificationHint).toBeUndefined()
  expect(events).toEqual(['model','model'])
})
