import {test,expect,type Page} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'

const origin='http://127.0.0.1:3481',api='/api/notifications'
const url='postgresql://notice_local@127.0.0.1:5458/notice_fixture'
const db=new PrismaClient({datasources:{db:{url}}})
const ids=[randomUUID(),randomUUID()],tokens=ids.map(()=>randomUUID())
const programs=ids.map(()=>randomUUID()),enrollments=ids.map(()=>randomUUID())
const notices=ids.map(()=>randomUUID()),titles=['تذكير ألف','تذكير باء']
const unread=(i:number)=>db.notification.count({where:{userId:ids[i],read:false}})
const bell=(p:Page)=>p.locator('header button[aria-label="الإشعارات"]:visible').first()
const mark='تحديد الكل كمقروء'
let ready=false
test.beforeAll(async({baseURL})=>{
  if(baseURL!==origin||process.env.NEXT_PUBLIC_APP_URL!==origin||process.env.DATABASE_URL!==url||
    process.env.DIRECT_URL!==url||process.env.NOTICE_DB_TEST!=='1'||process.env.VERCEL_ENV!=='preview')
    throw Error('Disposable local notification fixture only')
  const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  if(target.name!=='notice_fixture'||await db.user.count())throw Error('Expected empty fixture')
  for(const [i,id] of ids.entries()){
    await db.user.create({data:{id,email:id+'@example.test',name:'Fixture '+i,password:'disabled',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}})
    await db.session.create({data:{userId:id,token:createHash('sha256').update(tokens[i]).digest('hex'),expiresAt:new Date(Date.now()+3600000)}})
    const programId=programs[i],enrollmentId=enrollments[i]
    await db.program.create({data:{id:programId,slug:programId,titleAr:i?'برنامج باء':'برنامج ألف',description:'Synthetic',category:'DIPLOMA'}})
    await db.enrollment.create({data:{id:enrollmentId,userId:ids[0],programId,status:'ACTIVE'}})
    await db.programExtensionRequest.create({data:{userId:ids[0],enrollmentId,programId,requestedDays:i?17:9,reason:'Synthetic'}})
    await db.notification.create({data:{id:notices[i],userId:id,type:'GENERAL',title:titles[i],body:'Synthetic',link:i?null:'/dashboard/program/'+programs[1]}})
  }
  ready=true
})
test.beforeEach(async()=>{
  await db.notification.updateMany({where:{id:{in:notices}},data:{read:false}})
})
test.afterAll(async()=>{
  try{
    if(ready){
      await db.enrollment.deleteMany({where:{id:{in:enrollments}}})
      await db.user.deleteMany({where:{id:{in:ids}}})
      await db.program.deleteMany({where:{id:{in:programs}}})
    }
  }finally{await db.$disconnect()}
})
async function login(p:Page,i:number){
  await p.context().addCookies([{name:'aact_session',url:origin,value:tokens[i],httpOnly:true}])
}
async function start(p:Page,campus=false,history=false,freezeBeforeBell=false){
  // Turbopack's development reload channel can interrupt the campus launch.
  await p.routeWebSocket('**/_next/webpack-hmr**',()=>{})
  await login(p,0)
  // No delivery services or unrelated dashboard modules in this local exercise.
  const services=new Set([api,'/api/auth/me','/api/student/reminders','/api/my/enrollments',
    '/api/programs','/api/progress','/api/my/dashboard-summary','/api/campus/context'])
  await p.context().route('**/*',r=>{
    const url=new URL(r.request().url())
    if(url.origin!==origin||url.pathname==='/sw.js')return r.abort()
    if(url.pathname.startsWith('/api/')&&!services.has(url.pathname))return r.fulfill({status:404,json:{}})
    return r.continue()
  })
  if(campus){
    await p.goto(origin+'/campus?from=student#directory',{waitUntil:'domcontentloaded'})
    await p.locator('a[href="/dashboard"]:visible').first().click({timeout:60000})
  }else await p.goto(origin+'/dashboard',{waitUntil:'domcontentloaded'})
  if(history)return
  await p.locator('header button[aria-label="الإشعارات"]').first().waitFor({state:'attached',timeout:45000})
  await expect(bell(p)).toHaveText('1',{timeout:8000})
  if(campus)await expect(p.locator('[aria-label="تذكير دراسي"],[aria-label="تمديد أو تجديد البرنامج"]')).toContainText('برنامج ألف')
  // Freeze the page's timer only for the explicit cross-tab race below,
  // before the bell schedules its separate 1200ms auto-seen action.
  if(freezeBeforeBell)await p.clock.pauseAt(await p.evaluate(()=>Date.now()+5000))
  const loaded=p.waitForResponse(r=>r.url()===origin+api && r.request().method()==='GET')
  if(freezeBeforeBell){
    await expect(bell(p)).toBeVisible()
    await bell(p).dispatchEvent('click')
  }else await bell(p).click()
  expect((await loaded).status()).toBe(200)
  await expect(p.getByText(titles[0],{exact:true}).first()).toBeVisible()
}
test('campus exit, owned reminder and exact programme and request',async({page})=>{
  await start(page,true)
  const result=await (await page.request.get(origin+api)).json()
  expect(result.notifications.map((n:{id:string})=>n.id)).toEqual([notices[0]])
  await page.getByRole('button',{name:new RegExp(titles[0])}).click({timeout:6000})
  await expect.poll(()=>unread(0)).toBe(0)
  await expect(page).toHaveURL(new RegExp('/dashboard/program/'+programs[1]))
  const data=await (await page.request.get(origin+'/api/student/reminders?enrollmentId='+enrollments[1])).json()
  expect(data.requests.map((r:{requestedDays:number})=>r.requestedDays)).toEqual([17])
  const banner=page.locator('[aria-label="تذكير دراسي"],[aria-label="تمديد أو تجديد البرنامج"]')
  await expect(banner).toContainText('برنامج باء',{timeout:12000})
  await expect(banner).toContainText(/17 يومًا|التماس البرنامج — بانتظار/)
  await login(page,1)
  const denied=await (await page.request.get(origin+'/api/student/reminders?enrollmentId='+enrollments[1])).json()
  expect(denied.requests).toEqual([])
  expect(denied.reminders).toEqual([])
})
test('a second tab changes account before mark all',async({page,context})=>{
  const second=await context.newPage()
  await page.clock.install()
  const patches:unknown[]=[]
  page.on('request',req=>{if(req.url()===origin+api&&req.method()==='PATCH')patches.push(req.postDataJSON())})
  await start(page,false,false,true)
  try {
    await login(second,1)
    const button=page.getByRole('button',{name:mark})
    await expect(button).toBeVisible()
    await expect(button).toBeEnabled()
    const reply=page.waitForResponse(r=>r.url()===origin+api&&r.request().method()==='PATCH'&&r.request().postData()==='{}',{timeout:5000})
    // Dispatch the real visible control's click while its clock is frozen;
    // waiting for animation-frame stability here would race the other action.
    await button.dispatchEvent('click')
    expect((await reply).status()).toBe(409)
    expect(await unread(0)).toBe(1)
    expect(await unread(1)).toBe(1)
    const current=await (await second.request.get(origin+api)).json()
    expect(current.notifications.map((n:{id:string})=>n.id)).toEqual([notices[1]])
  } finally { await page.clock.resume() }
  await expect(page.getByText(titles[0],{exact:true})).toHaveCount(0)
  await expect(page.getByText(titles[1],{exact:true})).toHaveCount(0)
  expect(patches).toEqual([{}])
})
for(const saved of [false,true])test('lost mark-all response, committed='+saved,async({page})=>{
  let calls=0,seenCalls=0,markAllFailed=false
  // Register before the click to observe the explicit request failure and
  // never accept a poll or the seen-action read that started before it.
  page.on('requestfailed',request=>{
    if(request.url()===origin+api&&request.method()==='PATCH'&&request.postData()==='{}')markAllFailed=true
  })
  await page.route('**'+api,async route=>{
    if(route.request().method()!=='PATCH')return route.fallback()
    const body=route.request().postDataJSON()
    // Opening the bell also schedules a separate "seen these IDs" action.
    // In slower WebKit runs it can precede the explicit mark-all click.
    // Abort this separate write and check its exact scope; it is not a retry
    // of mark-all and must not settle any record in this lost-response test.
    if('ids' in body){
      expect(body).toEqual({ids:[notices[0]]})
      seenCalls++
      expect(seenCalls).toBeLessThanOrEqual(1)
      await route.abort()
      return
    }
    expect(body).toEqual({})
    calls++
    expect(calls).toBe(1)
    if(saved)expect((await route.fetch()).status()).toBe(200)
    await route.abort()
  })
  await start(page)
  // Observe the GET request beginning after the explicit PATCH, rather
  // than the response to the earlier automatic seen-action refresh.
  const read=page.waitForRequest(r=>r.url()===origin+api&&r.method()==='GET'&&markAllFailed,{timeout:8000})
    .then(r=>r.response()).catch(()=>null)
  await page.getByRole('button',{name:mark}).click({timeout:5000})
  const refreshed=await read
  expect(calls).toBe(1)
  expect(seenCalls).toBeLessThanOrEqual(1)
  expect(refreshed?.status()).toBe(200)
  expect((await refreshed!.json()).unread).toBe(saved?0:1)
  expect(await unread(0)).toBe(saved?0:1)
  await expect(bell(page)).toHaveText(saved?'':'1')
  expect(calls).toBe(1)
  expect(seenCalls).toBeLessThanOrEqual(1)
})
test('single notification replay leaves PostgreSQL row version unchanged',async({page})=>{
  await login(page,0)
  const write=()=>page.request.patch(origin+api,{data:{id:notices[0]}})
  const version=()=>db.$queryRaw`SELECT xmin::text AS version FROM "Notification" WHERE id=${notices[0]}`
  expect((await write()).status()).toBe(200)
  const once=await version()
  expect((await write()).status()).toBe(200)
  expect(await version()).toEqual(once)
})
test('revoked role blocks stale click and leaves the target unread',async({page})=>{
  // Change role between the real click and the server's authorization check.
  // Doing it before the click can let the automatic seen timer close the bell first.
  let changed=false,seenCalls=0,clickCalls=0
  await page.route('**'+api,async route=>{
    const req=route.request()
    if(req.method()!=='PATCH')return route.fallback()
    const body=req.postDataJSON()
    // The separate bell auto-seen request can win the response race before
    // the explicit click. Verify its scope but do not mark this fixture read.
    if('ids' in body){
      expect(body).toEqual({ids:[notices[0]]})
      seenCalls++
      expect(seenCalls).toBeLessThanOrEqual(1)
      return route.abort()
    }
    expect(body).toEqual({id:notices[0]})
    clickCalls++
    expect(clickCalls).toBe(1)
    await db.user.update({where:{id:ids[0]},data:{role:'VISITOR'}})
    changed=true
    await route.fallback()
  })
  await start(page)
  try{
    const response=page.waitForResponse(r=>r.url()===origin+api&&r.request().method()==='PATCH'&&r.request().postDataJSON().id===notices[0],{timeout:6000})
    await page.getByRole('button',{name:new RegExp(titles[0])}).click({timeout:6000})
    expect((await response).status()).toBe(409)
    expect(changed).toBe(true)
    expect(clickCalls).toBe(1)
    expect(seenCalls).toBeLessThanOrEqual(1)
    expect(await unread(0)).toBe(1)
    await expect(page).not.toHaveURL(/dashboard\/program/)
    await expect(page.getByText(titles[0],{exact:true})).toHaveCount(0)
  }finally{await db.user.update({where:{id:ids[0]},data:{role:'STUDENT'}})}
})
test('malformed intent cannot silently mark the entire inbox',async({page})=>{
  await login(page,0)
  const result=await page.request.patch(origin+api,{data:{id:''}})
  expect(await unread(0)).toBe(1)
  expect(result.status()).toBe(400)
})
test('history does not merge another account on the next page',async({page,context})=>{
  await db.notification.createMany({data:Array.from({length:21},(_,i)=>({userId:ids[0],type:'GENERAL',title:'History '+i,body:'Fixture',read:true}))})
  try{
    const other=await context.newPage()
    await start(page,false,true)
    await page.getByRole('button',{name:/إشعارات غير مقروءة/}).click({timeout:15000})
    const more=page.getByRole('button',{name:/عرض المزيد.*إشعار/})
    await expect(more).toBeVisible()
    await login(other,1)
    const next=page.waitForResponse(r=>r.url().includes('/api/notifications?take=20&skip=20'),{timeout:6000})
    await more.click({timeout:5000})
    expect((await next).status()).toBe(409)
    await expect(page.getByText(/^History /)).toHaveCount(0,{timeout:6000})
    await expect(page.getByText(titles[1],{exact:true})).toHaveCount(0)
    expect(await unread(1)).toBe(1)
  }finally{await db.notification.deleteMany({where:{userId:ids[0],title:{startsWith:'History '}}})}
})
