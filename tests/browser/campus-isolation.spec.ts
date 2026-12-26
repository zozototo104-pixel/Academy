import { test, expect } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'

const origin = 'http://127.0.0.1:3192'
const db = new PrismaClient()

test.afterAll(async()=>{ await db.$disconnect() })

test('campus keeps a verified draft and discards private services on identity or read failure',async({page,context})=>{
  const url = new URL(process.env.DATABASE_URL!)
  expect(url.host).toBe('127.0.0.1:55481')
  expect(url.pathname).toBe('/campus_isolation')
  expect(url.search).toBe('')
  expect(process.env.DIRECT_URL).toBe(url.href)
  expect(process.env.NEXT_PUBLIC_APP_URL).toBe(origin)
  expect(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}})).toBe(0)
  async function actor(name:string) {
    const token = randomUUID()
    const user = await db.user.create({data:{name, role:'STUDENT',password:randomUUID(),email:randomUUID()+'@example.invalid',
      emailVerifiedAt:new Date(),sessions:{create:{token:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+3600000)}}}})
    return {user,login:()=>context.addCookies([{url:origin,name:'aact_session',value:token,httpOnly:true}])}
  }
  const a = await actor('طالب أول')
  const b = await actor('طالب ثان')
  const program = await db.program.create({data:{slug:randomUUID(),titleAr:'برنامج خاص',category:'DIPLOMA',description:'QA',
    semestersCount:1,academicApproved:true,academicReadinessStatus:'APPROVED'}})
  await db.enrollment.create({data:{userId:a.user.id,programId:program.id,studyMode:'AI_SELF_STUDY',academicStartedAt:new Date(Date.now()-60000)}})
  const assignment = await db.programAssignment.create({data:{programId:program.id,title:'واجب خاص',description:'تمرين محلي',dueAt:new Date(Date.now()+3600000)}})
  // Do not let next dev refresh a mounted document as it compiles nested routes.
  await context.routeWebSocket(/\/_next\/hmr/,socket=>{
    const dev = socket.connectToServer()
    // React streams its development debug channel as binary frames on this socket.
    dev.onMessage(message=>{ if(typeof message!=='string') socket.send(message) })
  })
  await a.login()
  for (const status of ['WAITING_HUMAN_COHORT','CERTIFIED','ACTIVE']) {
    const {id} = await db.program.create({data:{slug:randomUUID(),titleAr:program.titleAr,category:'DIPLOMA',
      description:'QA',semestersCount:1,academicApproved:true,academicReadinessStatus:'APPROVED'}})
    await db.enrollment.create({data:{userId:a.user.id,programId:id,status}})
  }
  const snapshot = await page.request.get(origin+'/api/campus/context',{timeout:90000})
  expect(snapshot.headers()['x-campus-viewer']).toBe(JSON.stringify([a.user.id,'STUDENT']))
  const {programs} = await snapshot.json()
  expect(programs).toEqual(expect.arrayContaining([
    expect.objectContaining({state:'active',lectures:true}),
    expect.objectContaining({id:program.id,lectures:false}),
    expect.objectContaining({state:'waiting',lectures:false}),
    expect.objectContaining({state:'GRADUATED'}),
  ]))
  await context.route('**/*',r=>r.request().url().startsWith(origin+'/') && !r.request().url().includes('/api/monitoring/csp') ? r.continue() : r.abort())
  // Load both development bundles before the modal mounts. A fresh compilation can
  // refresh the parent document and discard the iframe independently of React.
  const work = origin+'/campus/work/'+program.id+'/assignments?item='+assignment.id
  for (const path of [work, origin+'/api/assignments?programId='+program.id, origin+'/api/campus/study',
    origin+'/api/campus/study/plan?programId='+program.id]) {
    expect((await page.request.get(path,{timeout:90000})).status()).toBe(200)
  }
  const frame = page.locator('iframe[name="academy-campus-service"]')
  const open = async()=>{
    await a.login()
    await page.goto(origin+'/campus?qa='+randomUUID()+'#directory',{waitUntil:'domcontentloaded'})
    const badge = page.getByRole('region',{name:'عليك اليوم'})
    await badge.getByRole('button').first().click()
    await badge.getByRole('button',{name:/واجب خاص/}).click()
    await badge.getByRole('button',{name:'افتح من الدليل'}).click()
    await expect(frame).toHaveAttribute('src',new RegExp(assignment.id))
    await expect(frame.contentFrame().getByLabel('إجابة الواجب')).toBeVisible()
  }
  const resume = ()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await page.goto(origin+'/campus?qa='+randomUUID()+'#directory',{waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:/مسؤولة الاستقبال/}).first().click({timeout:35000})
  await page.getByRole('tab',{name:'خيارات الموظف'}).click()
  const choices = page.getByLabel('اختر البرنامج',{exact:true})
  for(const label of ['دراسة ذاتية','بانتظار الدفعة البشرية','خريج'])
    await expect(choices.locator('option').filter({hasText:label})).toHaveCount(1)
  await open()
  const answer = frame.contentFrame().getByLabel('إجابة الواجب')
  await answer.fill('مسودة محلية')
  let release!:()=>void
  const hold = new Promise<void>(resolve=>{release=resolve})
  await page.route('**/api/campus/context',async r=>{await hold; await r.continue()},{times:1})
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(frame).toBeHidden()
  await page.evaluate(()=>{
    Reflect.deleteProperty(document,'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(frame).toBeHidden()
  await expect(frame).toHaveCount(1)
  release()
  await expect(frame).toBeVisible()
  await expect(answer).toHaveValue('مسودة محلية')
  await expect.poll(()=>db.privateStudyWork.findMany({where:{userId:a.user.id},select:{value:true,revision:true}}))
    .toEqual([{value:'مسودة محلية',revision:1}])
  await b.login()
  let complete!:()=>void
  const blocked = new Promise<void>(resolve=>{complete=resolve})
  await page.route('**/api/campus/context',async r=>{await blocked; await r.continue()},{times:1})
  await resume()
  await expect(frame).toHaveCount(0)
  complete()
  await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
  await expect(frame).toHaveCount(0)
  await expect(page.getByText('واجب خاص',{exact:false})).toHaveCount(0)
  for (const mode of ['http','network','restore','guest','after','disabled']) {
    await test.step('open private record before '+mode,open)
    if(mode==='restore') await page.evaluate(()=>{
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
      window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
    })
    else if(mode==='guest' || mode==='disabled') {
      if(mode==='guest') await context.clearCookies()
      else await db.user.update({where:{id:a.user.id},data:{status:'DISABLED'}})
      const read = page.waitForResponse('**/api/campus/context')
      await resume()
      expect((await (await read).json()).role).toBe(mode==='guest'?'GUEST':'DISABLED')
    } else if(mode==='after') {
      await page.route('**/api/campus/context',async r=>{
        const response = await r.fetch()
        await b.login()
        await r.fulfill({response})
      },{times:1})
      await resume()
    } else {
      await page.route('**/api/campus/context',r=>mode==='http'?r.fulfill({status:503}):r.abort(),{times:1})
      await resume()
    }
    await expect(frame).toHaveCount(0)
  }
  expect(await db.privateStudyWork.findMany({where:{userId:a.user.id},select:{value:true,revision:true}}))
    .toEqual([{value:'مسودة محلية',revision:1}])
  expect(await db.privateStudyWork.count({where:{userId:b.user.id}})).toBe(0)
  expect(await db.assignmentSubmission.count({where:{assignmentId:assignment.id}})).toBe(0)
})
