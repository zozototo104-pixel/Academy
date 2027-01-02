/// <reference types="bun-types" />
/** Local-only component integration: actual DashboardView with synthetic fetch records.
 * No Next dev/HMR channel, session, service worker, external service or production app.
 */
import { chromium, webkit } from '@playwright/test'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
const output=await Bun.build({entrypoints:[resolve('tests/browser/notification-viewer-harness.tsx')],target:'browser',define:{'process.env.NODE_ENV':'"development"'}})
if(!output.success)throw Error(output.logs.map(String).join('\n'))
const js=await output.outputs[0].text()
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){
 const path=new URL(req.url).pathname
 if(path==='/fixture.js')return new Response(js,{headers:{'content-type':'text/javascript'}})
 if(path==='/')return new Response('<!doctype html><html><body><div id="root"></div><script>window.process={env:{NODE_ENV:"development"},nextTick:(f,...a)=>queueMicrotask(()=>f(...a))}</script><script type="module" src="/fixture.js"></script></body></html>',{headers:{'content-type':'text/html'}})
 return new Response('',{status:404})
}})
const name=process.env.NOTIFICATION_BROWSER==='webkit'?'webkit':'chromium'
const engine=name==='webkit'?webkit:chromium
let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined
try{
 browser=await engine.launch({...(name==='chromium'&&process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--disable-gpu','--no-zygote','--renderer-process-limit=2']}:{} )})
 const page=await browser.newPage({viewport:{width:1800,height:1050}})
 page.on('pageerror',e=>console.error('component page error:',e.stack||e.message))
 await page.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort())
 await page.goto(server.url.href)
 await page.getByRole('heading',{name:'أهلاً Fixture A',exact:true}).waitFor({timeout:20000})
 await page.evaluate(()=>(window as any).qaNotificationFixture.openHistory())
 const more=page.getByRole('button',{name:/عرض المزيد.*إشعار/})
 await more.waitFor({timeout:10000})
 await page.getByText(/^Race A /).first().waitFor({timeout:10000})
 const bell=page.locator('header button[aria-label="الإشعارات"]').first()
 await bell.click()
 await page.locator('header').getByText('Race A 0',{exact:true}).waitFor({timeout:10000})
 const oldBell=await bell.elementHandle()
 assert(oldBell)
 const dashboard=await page.getByTestId('student-dashboard-layout').elementHandle()
 assert(dashboard)
 await page.evaluate(()=>(window as any).qaNotificationFixture.switchViewer())
 await page.getByRole('heading',{name:'أهلاً Fixture B',exact:true}).waitFor({timeout:10000})
 assert(await dashboard.evaluate(el=>el===document.querySelector('[data-testid="student-dashboard-layout"]')),'Dashboard remounted unexpectedly')
 assert(await oldBell.evaluate(el=>!el.isConnected),'notification bell reused a previous viewer DOM')
 assert.equal(await page.locator('header').getByText(/^Race A /).count(),0,'old notification list remained in header')

 if(await more.isVisible()){
  await more.click()
  await page.getByText(/^Race B /).first().waitFor({timeout:3000}).catch(()=>{})
 }
 const stale=await page.evaluate(()=>(window as any).qaNotificationFixture.stale())
 const leaked=await page.getByText(/^Race A /).count()
 console.log('before B first page: old-offset requests='+stale+' old rendered rows='+leaked+' more controls='+(await more.count()))
 assert.equal(stale,0,'new viewer requested old pagination offset before first page')
 assert.equal(leaked,0,'old viewer notifications remain rendered under the new identity')
 assert.equal(await more.count(),0,'old viewer load-more control remains available')
 await page.evaluate(()=>(window as any).qaNotificationFixture.release())
 await page.getByText(/^Race B /).first().waitFor({timeout:10000})
 await more.click()
 await page.getByText('Race B 24',{exact:true}).waitFor({timeout:10000})
 assert.equal(await page.getByText(/^Race B /).count(),25)
 assert.equal(await page.getByText(/^Race A /).count(),0)
 console.log(name+': actual mounted DashboardView identity/offset isolation passed')
}finally{await browser?.close();server.stop(true)}
