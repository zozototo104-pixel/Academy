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
    // Plain negation keeps the existing unavailable reply unchanged.
    const negated=await ask('reception','ما بدي أعرف مين مشرفي')
    assert.equal(negated.outcome,'unavailable')
    assert.equal(negated.publicAccessCondition,undefined)
    assert.equal(negated.desk,'reception')
    assert.deepEqual(negated.actions,[])
    // الملك seq1802: ambiguous/compound advisor-or-lecture questions
    // clarify with no target desk, no condition and no actions, instead
    // of chasing other-person wordings (feminine forms included).
    for(const question of ['مين مشرف أخوي؟','مشرفي ولا مشرف غيري؟',
      'مين مشرف أختي؟','مين محاضر زميلتي؟','مين مشرف صديقي؟',
      'مشرفي ومشرف أختي؟','أنا وأختي مين مشرفنا؟','أنا وأختي مين مشرفي؟',
      'من مشرفي وكيف أحضر محاضرتي؟','من مشرفي وكم رسومي؟']){
      const ambiguous=await ask('reception',question)
      assert.equal(ambiguous.outcome,'clarify',question)
      assert.equal(ambiguous.publicAccessCondition,undefined,question)
      assert.equal(ambiguous.desk,'reception',question)
      assert.deepEqual(ambiguous.actions,[],question)
    }
    // Clear positive own-service forms still navigate during the outage.
    const ownLecture=await ask('reception','متى محاضرتي؟')
    assert.equal(ownLecture.desk,'lecturer')
    assert.deepEqual(ownLecture.actions.map(a=>a.href),['/apply'])
    role='ADMIN'
    assert.equal((await ask('advisor','كيف أسأل مشرفي؟')).publicAccessCondition,undefined)
  `])
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
