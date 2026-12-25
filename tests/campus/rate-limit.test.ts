import { expect, test } from 'bun:test'

test('both campus routes share durable limits and stop before private reads on overflow or store outage', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test'
      import assert from 'node:assert/strict'
      const rows = new Map()
      let reads = 0, replies = 0, unavailable = false
      Date.now = () => 1_800_000_015_000
      Math.random = () => 0.5
      mock.module('next/server', () => ({NextRequest: Request, NextResponse: Response}))
      mock.module('@/lib/db', () => ({db: {keyRateWindow: {upsert: async ({where,create,update}) => {
        if (unavailable) throw new Error('isolated rate store unavailable')
        const key = JSON.stringify(where.keyHash_window_windowStart)
        const count = rows.has(key) ? rows.get(key) + update.count.increment : create.count
        rows.set(key,count)
        return {count}
      }}}}))
      mock.module('@/lib/campus-context', () => ({readCampusContext: async () => (++reads,{})}))
      mock.module('@/lib/campus-talk', () => ({ parseCampusQuestion: (input) => ({desk:'reception',question:'اختبار'}) }))
      mock.module('@/lib/campus-hub', () => ({ deskProfile: async () => undefined, countCampus: async () => null }))
      mock.module('@/lib/campus-employee', () => ({
        parseCampusHistory: () => [],
        answerCampusEmployee: async () => (++replies,{answer:'fixture',desk:'reception',source:'ai',actions:[]}),
      }))
      const {GET} = await import('./src/app/api/campus/context/route')
      const {POST} = await import('./src/app/api/campus/talk/route')
      const replica = await import('./src/lib/campus-rate-limit.ts?replica=2')
      const get = () => new Request('https://example.test/api/campus/context',{headers:{'x-real-ip':'192.0.2.3'}})
      const post = () => new Request('https://example.test/api/campus/talk',{
        method:'POST',headers:{'x-real-ip':'192.0.2.3','content-type':'application/json'},
        body:'{"desk":"reception","text":"اختبار"}',
      })
      for (let i=0;i<59;i++) assert.equal(await replica.campusRateLimitResponse(get(),'context',{}),null)
      assert.equal((await GET(get())).status,200)
      const overflow = await GET(get())
      assert.equal(overflow.status,429)
      assert.equal(overflow.headers.get('cache-control'),'private, no-store')
      assert.ok(Number(overflow.headers.get('retry-after')) > 0)
      assert.equal(reads,1)
      for (let i=0;i<60;i++) assert.equal(await replica.campusRateLimitResponse(post(),'talk',{}),null)
      assert.equal((await POST(post())).status,429)
      assert.equal(reads,1)
      assert.equal(replies,0)
      Date.now = () => 1_800_000_075_000
      assert.equal((await POST(post())).status,200)
      assert.equal(replies,1)
      unavailable = true
      assert.equal((await GET(get())).status,503)
      assert.equal((await POST(post())).status,503)
      assert.equal(reads,2)
      assert.equal(replies,1)
  `], { cwd: process.cwd() })
  expect({ code: result.exitCode, stderr: result.stderr.toString() }).toEqual({ code: 0, stderr: '' })
})
