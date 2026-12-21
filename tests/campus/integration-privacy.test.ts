import { expect, test } from 'bun:test'

// Exercise real handlers and question policy with isolated context/rate storage,
// in a child runtime so no mock persists in other tests.
test('campus endpoints ignore identity hints, isolate consecutive sessions and fail closed', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { NextRequest } from 'next/server'
    mock.module('@/lib/db', () => ({ db: { keyRateWindow: {
      upsert: async () => ({ count: 1 }), deleteMany: async () => ({ count: 0 }),
    } } }))
    let actor = ''
    let reads = 0
    mock.module('@/lib/campus-context', () => ({
      readCampusContext: async () => {
        reads++
        if (actor === 'error') throw Error('private connection error')
        return actor ? {
          name: actor, programs: [{id: actor, title: 'Course', supervisor: 'advisor-' + actor}], cards: [],
        } : {name:null, programs:[], cards:[]}
      },
    }))
    const { GET } = await import('./src/app/api/campus/context/route')
    const { POST } = await import('./src/app/api/campus/talk/route')
    const check = async (response, status) => {
      assert.equal(response.status, status)
      assert.match(response.headers.get('cache-control'), /no-store/)
      assert.match(response.headers.get('vary'), /Cookie/i)
      assert.match(response.headers.get('vary'), /Authorization/i)
      return response.json()
    }
    const get = () => GET(new NextRequest('https://campus.invalid/api/campus/context?userId=alpha&programId=alpha', {
      headers: {'x-user-id':'alpha'},
    }))
    const ask = (programId, site = 'same-origin', question = 'من مشرفي؟') => POST(new NextRequest('https://campus.invalid/api/campus/talk?userId=alpha', {
      method:'POST', headers:{'content-type':'application/json','sec-fetch-site':site,'x-user-id':'alpha'},
      body:JSON.stringify({desk:'advisor', question, userId:'alpha', programId,
        context:{name:'injected'}, supervisor:'injected', answer:'injected'}),
    }))
    await check(await ask('alpha','cross-site'),400)
    assert.equal(reads,0)
    for (actor of ['alpha','beta','']) {
      const context = await check(await get(),200)
      assert.equal(context.name, actor || null)
      const reply = await check(await ask(undefined),200)
      assert.ok(!reply.answer.includes('injected'))
      if (actor) {
        // No provider in this isolated run: honest AI emergency, never a
        // ready record answer and never another session's supervisor.
        assert.equal(reply.source, 'records')
        assert.match(reply.answer, /تعذّر/)
        assert.ok(!reply.answer.includes('advisor-' + actor))
      }
      if (actor !== 'alpha') {
        assert.ok(!JSON.stringify({context,reply}).includes('advisor-alpha'))
        await check(await ask('alpha'),403)
      }
    }
    for (const [q, intent, desk] of [
      ['متابعة طلب القبول', 'status', 'admissions-officer'], ['رفع مستند', 'status', 'admissions-officer'],
      ['محاضر بشري', 'mode', 'admissions-officer'], ['سداد', 'pay', 'finance-scholarships'],
      ['أين وصلت في وحداتي', 'progress', 'academic-supervisor'], ['لا تعمل الصفحة', 'bug', 'support'],
      ['شهادتي', 'certificates', 'research'], ['بحث التخرج', 'research', 'research'],
      ['طلب لقاء مع المشرف', 'contact', 'advisor'], ['التماس', 'appeal', 'exams-appeals'],
    ]) {
      const reply = await check(await ask(undefined,'same-origin',q),200)
      assert.equal(reply.desk,desk,q)
      assert.equal(reply.intent,intent,q)
    }
    actor = 'error'
    for (const response of [await get(), await ask('alpha')]) {
      const body = await check(response,503)
      assert.ok(!JSON.stringify(body).includes('private connection error'))
    }
  `], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
