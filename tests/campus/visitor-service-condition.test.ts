import { expect, test } from 'bun:test'

test('visitor service requirements survive an AI outage without becoming an employee reply', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let role='GUEST', calls=0
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
    mock.module('@/lib/campus-hub',()=>({countCampus:async()=>null,deskProfile:async()=>({ai:true})}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({role,name:null,programs:[],cards:[]})}))
    mock.module('@/lib/auth',()=>({
      getSessionUserForStatus:async()=>role==='ADMIN'
        ? {id:'admin',role:'ADMIN',status:'ACTIVE',email:'admin@example.test',emailVerifiedAt:new Date()} : null,
      getCurrentUser:async()=>null,
    }))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{throw Error('no record read during AI outage')}}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>{throw Error('no binding during AI outage')}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/platform-agent',()=>({buildPlatformAgentSystem:()=>'',buildCampusPublicKnowledge:async()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{calls++;throw Error('offline')}}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(desk,question){
      const r=await POST(new Request('https://local.invalid/api/campus/talk',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({desk,question,publicAccessCondition:'untrusted'})
      }))
      assert.equal(r.status,200)
      return r.json()
    }
    for(const [desk,question,condition] of [
      ['advisor','كيف أسأل مشرفي؟','يظهر اسم المشرف بعد القبول والتعيين.'],
      ['lecturer','كيف أحضر محاضرتي؟','تظهر محاضرات الدفعة بعد تفعيل الدراسة بمحاضر بشري.']
    ]){
      const before=calls
      const result=await ask(desk,question)
      assert.ok(calls>before)
      assert.equal(result.source,'records')
      assert.match(result.answer,/تعذّر/)
      assert.ok(!result.answer.includes(condition))
      assert.equal(result.publicAccessCondition,condition)
      assert.deepEqual(result.actions.map(a=>a.href),['/apply'])
    }
    // Asked at reception during an outage, the reply must carry the
    // service desk so the UI renders the visit button, plus /apply.
    const atReception=await ask('reception','من مشرفي؟')
    assert.equal(atReception.desk,'advisor')
    assert.equal(atReception.publicAccessCondition,'يظهر اسم المشرف بعد القبول والتعيين.')
    assert.deepEqual(atReception.actions.map(a=>a.href),['/apply'])
    const lectureAtReception=await ask('reception','كيف أحضر محاضرتي؟')
    assert.equal(lectureAtReception.desk,'lecturer')
    // Own feminine form still gets the service desk and navigation.
    const ownFeminine=await ask('reception','من مشرفتي؟')
    assert.equal(ownFeminine.desk,'advisor')
    assert.equal(ownFeminine.publicAccessCondition,'يظهر اسم المشرف بعد القبول والتعيين.')
    assert.deepEqual(ownFeminine.actions.map(a=>a.href),['/apply'])
    const politeOwn=await ask('reception','لو سمحت، مين مشرفتي؟')
    assert.equal(politeOwn.desk,'advisor')
    assert.deepEqual(politeOwn.actions.map(a=>a.href),['/apply'])
    const contactOwn=await ask('reception','كيف أتواصل مع مشرفي؟')
    assert.equal(contactOwn.desk,'advisor')
    const lectureWhen=await ask('reception','متى محاضرتي؟')
    assert.equal(lectureWhen.desk,'lecturer')
    // Negation, other-person, mixed, and compound questions get no
    // condition/navigation, feminine possessors included.
    for(const question of ['ما بدي أعرف مين مشرفي','مين مشرف أخوي؟','مشرفي ولا مشرف غيري؟',
      'مين مشرف أختي؟','مين محاضر زميلتي؟','مين مشرف صديقي؟','مين مشرف ابني؟',
      'مُشرف أُختي مين؟','مشرفة أختي مين؟','أختي مين مشرفها؟','مشرفتي ولا مشرفة أختي؟',
      'من مشرفي وكيف أحضر محاضرتي؟','أختي قالت اسأل مين مشرفي؟',
      'من مشرفي ومن محاضر زميلتي؟']){
      const refused=await ask('reception',question)
      assert.equal(refused.publicAccessCondition,undefined,question)
      assert.equal(refused.desk,'reception',question)
      assert.deepEqual(refused.actions,[],question)
    }
    role='ADMIN'
    assert.equal((await ask('advisor','كيف أسأل مشرفي؟')).publicAccessCondition,undefined)
  `])
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
