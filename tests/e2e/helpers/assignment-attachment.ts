import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {BrowserContext, Page} from '@playwright/test'

// For the disposable local QA fixture only. Call once per new blank assignment
// with two independent synthetic sessions, after verifying database isolation.
export async function exerciseAssignmentUpload(page:Page, other:BrowserContext, tag:string, otherProgram:string) {
  const origin='http://127.0.0.1:3218'
  const context=page.context()
  const path=origin+'/campus/work/qap/assignments?item='+encodeURIComponent(tag)
  const get=async (client:BrowserContext,program='qap')=>{
    const result=await client.request.get(origin+'/api/assignments?programId='+encodeURIComponent(program),{maxRedirects:0})
    assert.equal(result.status(),200)
    return (await result.json()).assignments.find((row:{id:string})=>row.id===tag)
  }
  const initial=await get(context)
  assert.equal(initial.submission,null)
  const draftScope=initial.draft.scope
  assert(draftScope && initial.draft.revision===0)
  assert.notEqual(draftScope,(await get(other)).draft.scope)
  const answer='مسودة مرفق تجريبية'
  const file={name:'mobile-proof.txt',mimeType:'text/plain',buffer:Buffer.from('Test assignment\n'.repeat(8192))}
  const cdp=await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:4})
  let cut=0,total=0,posts=0,commits=0,failCheck=false
  const server=createServer(req=>{
    req.once('data',buf=>{
      cut=buf.length
      total=Number(req.headers['content-length'])
      req.destroy()
    })
  })
  try{
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject)
      server.listen(0,'127.0.0.1',resolve)
    })
    const address=server.address()
    assert(address && typeof address==='object')
    await page.route(origin+'/api/assignments',async route=>{
      if(route.request().method()!=='POST')return route.continue()
      posts++
      // Interrupt actual multipart transfer, then lose a successful server response.
      if(posts===1)return route.continue({url:'http://127.0.0.1:'+address.port+'/api/assignments'})
      if(posts>2)return route.abort()
      const response=await route.fetch({timeout:60000,maxRetries:0,maxRedirects:0})
      if(response.ok())commits++
      await route.abort('connectionreset')
    })
    await page.route('**/api/assignments?**',route=>
      failCheck&&route.request().method()==='GET'?route.abort():route.continue())
    page.on('dialog',dialog=>dialog.accept())
    await page.goto(path,{timeout:90000})
    const editor=page.getByLabel('إجابة الواجب')
    const picker=page.getByLabel('ملف الواجب')
    const submit=page.getByRole('button',{name:'تسليم الواجب',exact:true})
    const verify=page.getByRole('button',{name:'تحقّق من السجل',exact:true})
    await editor.fill(answer)
    await page.getByText(/حُفظ نص المسودة/).waitFor()
    await picker.setInputFiles(file)
    await picker.setInputFiles([])
    await page.getByText(/المسودة تحفظ النص فقط/).waitFor()
    assert(await submit.isEnabled())
    await picker.setInputFiles(file)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await submit.tap()
    await verify.waitFor()
    assert(cut>0 && cut<total)
    assert.equal((await get(context)).submission,null)
    failCheck=true
    await verify.tap()
    await page.getByText(/تعذّر التحقق من السجل/).waitFor()
    assert(await verify.isEnabled())
    const files=()=>picker.evaluate((el:HTMLInputElement)=>el.files?.length)
    assert.equal(await files(),1)
    failCheck=false
    await verify.tap()
    await page.getByText(/لم يظهر تسليم جديد/).waitFor()
    assert.equal(await files(),1)
    await page.reload()
    await page.getByText(/استعدنا الدفتر دون الملف/).waitFor()
    assert.equal(await editor.inputValue(),answer)
    assert.equal(await files(),0)
    assert(await submit.isDisabled())
    assert(!await page.evaluate(()=>JSON.stringify(sessionStorage).includes('mobile-proof.txt')))
    assert.equal((await get(other)).draft.value,'')
    assert.equal(await get(context,otherProgram),undefined)
    await picker.setInputFiles(file)
    await submit.tap()
    await verify.waitFor({timeout:65000})
    assert.equal(commits,1)
    await verify.tap()
    await page.getByText('آخر تسليم',{exact:false}).first().waitFor()
    await page.getByText(file.name,{exact:true}).waitFor()
    await page.getByText('مراجعة إمكانية التعديل',{exact:true}).waitFor()
    const saved=(await get(context)).submission
    assert.equal(saved.answerText,answer)
    assert.equal(saved.fileName,file.name)
    assert.equal((await get(other)).submission,null)
    const download=new URL(saved.downloadUrl,origin)
    assert.equal(download.origin,origin)
    const link=await context.request.get(download.href,{headers:{accept:'application/json'},maxRedirects:0})
    assert.equal(link.status(),200)
    const signed=new URL((await link.json()).url,origin)
    assert.equal(signed.origin,origin)
    const resource=await context.request.get(signed.href,{maxRedirects:0})
    assert.equal(resource.status(),200)
    assert.deepEqual(await resource.body(),file.buffer)
    const forbidden=await other.request.get(download.href,{maxRedirects:0})
    assert([403,404].includes(forbidden.status()))
    const replay=await context.request.post(origin+'/api/assignments',{
      multipart:{assignmentId:tag,draftScope,answerText:answer,file},maxRedirects:0,
    })
    assert.equal(replay.status(),409)
    assert.equal((await get(context)).submission.submittedAt,saved.submittedAt)
    assert.equal(posts,2)
    return {cut,total,posts,commits,bytes:file.buffer.length,other:forbidden.status(),replay:replay.status()}
  }finally{
    server.close()
    await cdp.detach()
  }
}
