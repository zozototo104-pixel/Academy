/// <reference types="bun-types" />
/** Actual local component; all provider/admin responses synthetic. */
import { chromium, webkit } from '@playwright/test'
import { strict as assert } from 'node:assert'
const build = await Bun.build({ entrypoints: ['tests/browser/ai-ranking-sweep-harness.tsx'], target:'browser', define:{'process.env.NODE_ENV':'"development"'} })
if (!build.success) throw Error(build.logs.map(String).join('\n'))
const js = await build.outputs[0].text()
const server = Bun.serve({ hostname:'127.0.0.1', port:0, fetch(req) {
  if (new URL(req.url).pathname === '/fixture.js') return new Response(js,{headers:{'content-type':'text/javascript'}})
  return new Response('<!doctype html><div id="root"></div><script>window.process={env:{NODE_ENV:"development"},nextTick:(f,...a)=>queueMicrotask(()=>f(...a))}</script><script type="module" src="/fixture.js"></script>',{headers:{'content-type':'text/html'}})
} })
const name = process.env.SWEEP_BROWSER === 'webkit' ? 'webkit' : 'chromium'
const browser = name === 'webkit' ? await webkit.launch() : await chromium.launch(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE, args:['--disable-gpu','--no-zygote','--renderer-process-limit=2'] } : {})
const candidates = ['a','b','c','d','e','f'].map((model,i)=>({ provider:i<4?'GEMINI':'OPENROUTER',model,eligible:true,qualified:false,costTier:'unknown',balance:'unknown',score:null,components:null,excludedReason:null,probe:null }))
const monitoring = { mode:{auto:true,value:'1'},rankings:[{purpose:'CHAT',candidates}], health:[],routerState:[],transitions:[],failovers:[],autoFailovers:[] }
try {
  for (const scenario of ['complete','lost','session','unmount']) {
    const page = await browser.newPage()
    const calls: { provider:string; models:string[]; actorId:string }[] = []
    let getCount = 0
    let release!: () => void
    const gate = new Promise<void>(resolve=>{release=resolve})
    await page.route('**/*', async route=>{
      const url = new URL(route.request().url())
      if (url.origin !== server.url.origin) return route.abort()
      if (url.pathname === '/api/admin/ai-monitoring') { getCount++; return route.fulfill({json:monitoring}) }
      if (url.pathname === '/api/admin/system') {
        const body = route.request().postDataJSON()
        calls.push(body)
        if (scenario === 'lost') return route.abort()
        if (scenario === 'session' || scenario === 'unmount') await gate
        const result = body.models.map((model:string)=>({provider:body.provider, model, outcome:model==='b'?'cooldown':model==='c'?'paid':model==='d'?'nontext':model==='e'?'unavailable':model==='f'?'invalid':'success'}))
        return route.fulfill({ json:{ok:true,complete:true,results:result} }).catch(()=>{})
      }
      return route.continue()
    })
    await page.goto(server.url.href)
    const button = page.getByTestId('ai-chat-model-sweep')
    await button.click()
    if(scenario==='complete'){
      await page.getByText(/اكتمل الفحص: 6 \/ 6/).waitFor()
      assert.deepEqual(calls.map(call=>call.models),[['a','b','c'],['d'],['e','f']])
      assert(calls.every(call=>call.actorId==='fixture-a'))
      for(const outcome of ['success','cooldown','paid','nontext','unavailable','invalid']) assert.match(await page.locator(`[data-outcome="${outcome}"]`).innerText(),/: 1$/)
      assert(await button.isDisabled())
      assert.equal(getCount,2)
    }else if(scenario==='lost'){
      await page.getByText(/توقف الفحص دون إعادة المحاولة/).waitFor()
      assert.equal(calls.length,1)
      assert(await button.isDisabled())
    }else{
      await page.waitForFunction(()=>document.querySelector('[data-testid="ai-chat-sweep-results"]'))
      for(let i=0;!calls.length&&i<100;i++) await new Promise(r=>setTimeout(r,10))
      assert.equal(calls.length,1)
      await page.evaluate((kind)=>kind==='session'?(window as any).sweepFixture.switchActor():(window as any).sweepFixture.unmount(),scenario)
      release()
      await page.waitForTimeout(500)
      assert.equal(calls.length,1)
      if (scenario === 'session') assert.equal(await page.getByTestId('ai-chat-sweep-results').count(),0)
    }
    await page.close()
    console.log('Actual mounted '+name+':',scenario,'passed')
  }
} finally { await browser.close(); server.stop(true) }
