import {test, expect, type Page} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'

const api='/api/campus/director/bookings'
const origin='http://127.0.0.1:3478'
const dbURL=process.env.CAMPUS_DIRECTOR_BOOKING_TEST_DB || ''
const parsed=(()=>{try{return new URL(dbURL)}catch{return null}})()
const safeDb=parsed?.protocol==='postgresql:'&&parsed.hostname==='127.0.0.1'&&parsed.port==='55487'&&parsed.pathname==='/academy_director_booking'&&!parsed.search&&!parsed.hash
const db=new PrismaClient({datasources:{db:{url:safeDb?dbURL:'postgresql://unused@127.0.0.1:1/academy_director_booking'}}})
const tag=randomUUID()
const stamp=new Date('2026-01-01T10:00:00.000Z')
const ids=[tag+'-a',tag+'-b']
const programs=[tag+'-one',tag+'-two']
const tokens=ids.map(()=>randomUUID())
const caseId=(owner:number,p:number)=>ids[owner]+'-'+p
const active=(owner=0)=>db.campusDirectorBooking.findUnique({where:{activeOwnerId:ids[owner]}})
let verified=false

test.beforeAll(async({baseURL})=>{
  if(!safeDb || baseURL!==origin || process.env.NEXT_PUBLIC_APP_URL!==origin || process.env.DATABASE_URL!==dbURL ||
     process.env.DIRECT_URL!==dbURL || process.env.VERCEL_ENV!=='preview'||process.env.AACT_CAMPUS_DIRECTOR_QA!=='true')
    throw Error('Disposable loopback booking environment required')
  const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  if(target.name!=='academy_director_booking'||await db.user.count())throw Error('Empty booking database required')
  verified=true
  for(const [i,id] of programs.entries())await db.program.create({data:{id,slug:id,titleAr:i?'برنامج باء':'برنامج ألف',category:'DIPLOMA',description:'Synthetic only'}})
  for(const [owner,userId] of ids.entries()){
    await db.user.create({data:{id:userId,email:userId+'@example.test',name:'Synthetic student',role:'STUDENT',status:'ACTIVE',password:'disabled',emailVerifiedAt:stamp}})
    await db.session.create({data:{userId,token:createHash('sha256').update(tokens[owner]).digest('hex'),expiresAt:new Date(Date.now()+3600000)}})
    for(const [p,programId] of programs.entries()){
      const enrollment=await db.enrollment.create({data:{userId,programId,status:'ACTIVE'}})
      await db.reopenAppeal.create({data:{id:caseId(owner,p),userId,programId,enrollmentId:enrollment.id,
        semester:1,status:'REJECTED',reason:'Synthetic',decisionDeadline:stamp,decidedAt:stamp}})
    }
  }
})
test.afterEach(async()=>{
  if(verified)await db.campusDirectorBooking.deleteMany({where:{ownerId:{in:ids}}})
})
test.afterAll(async()=>{
  try{
    if(verified){
      expect(await db.notification.count()).toBe(0)
      await db.reopenAppeal.deleteMany({where:{userId:{in:ids}}})
      await db.enrollment.deleteMany({where:{userId:{in:ids}}})
      await db.session.deleteMany({where:{userId:{in:ids}}})
      await db.user.deleteMany({where:{id:{in:ids}}})
      await db.program.deleteMany({where:{id:{in:programs}}})
    }
  }finally{await db.$disconnect()}
})

async function open(page:Page,owner=0){
  await page.context().addCookies([{name:'aact_session',value:tokens[owner],url:origin,httpOnly:true}])
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await page.goto(origin+'/campus/director')
  await expect(page.getByLabel('القضية الموثّقة')).toBeVisible()
}
async function choose(page:Page,program=0,index=1){
  await page.getByLabel('القضية الموثّقة').selectOption(JSON.stringify(['REOPEN_REJECTED',caseId(0,program),stamp.toISOString()]))
  const [startsAt]=await page.getByLabel('الموعد بتوقيت غزة').selectOption({index})
  await page.locator('textarea').fill('Synthetic draft')
  return {action:'book',caseId:caseId(0,program),caseType:'REOPEN_REJECTED',decidedAt:stamp.toISOString(),startsAt,summary:'Synthetic draft'}
}
const submit='احجز الموعد',cancel='إلغاء الموعد'
async function click(page:Page,name:string,accept=true){
  let prompt=''
  page.once('dialog',async d=>{prompt=d.message();await (accept?d.accept():d.dismiss())})
  await page.getByRole('button',{name,exact:true}).click()
  return prompt
}
async function drop(page:Page,commit:boolean){
  const codes:number[]=[]
  await page.route('**'+api,async route=>{
    if(route.request().method()!=='POST')return route.fallback()
    codes.push(commit?(await route.fetch({maxRetries:0})).status():0)
    await route.abort('failed')
  })
  return codes
}

test('declined confirmation writes nothing and identifies the chosen programme',async({page})=>{
  await open(page)
  await choose(page,1)
  const posts:string[]=[]
  page.on('request',r=>{if(r.method()==='POST'&&r.url()===origin+api)posts.push(r.url())})
  expect.soft(await click(page,submit,false)).toContain('برنامج باء')
  expect.soft(posts).toHaveLength(0)
  expect(await active()).toBeNull()
})

test('stale tab cannot claim success for another summary or programme',async({page,context})=>{
  await open(page)
  const second=await context.newPage()
  await open(second)
  const proposal=await choose(page)
  await choose(second)
  await second.locator('textarea').fill('Different draft')
  await click(page,submit)
  await expect(page.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
  const saved=await active()
  expect(saved).toMatchObject({caseId:caseId(0,0),summary:proposal.summary})
  const reply=second.waitForResponse(r=>r.url()===origin+api&&r.request().method()==='POST')
  await click(second,submit)
  expect((await reply).status()).toBe(409)
  await expect(second.locator('main [role=alert]')).toBeVisible()
  expect((await page.request.post(api,{data:proposal})).status()).toBe(200)
  expect((await page.request.post(api,{data:{...proposal,caseId:caseId(0,1)}})).status()).toBe(409)
  expect(await active()).toEqual(saved)
  expect(await db.campusDirectorBooking.count()).toBe(1)
})

test('lost replies before and after commit, cancellation, rebooking and stale cancellation',async({page})=>{
  await open(page)
  const proposal=await choose(page)
  const before=await drop(page,false)
  await click(page,submit)
  await expect(page.locator('main [role=alert]')).toBeVisible()
  expect(before).toEqual([0])
  expect(await active()).toBeNull()
  await expect(page.locator('textarea')).toHaveValue(proposal.summary)
  await page.unroute('**'+api)
  const booked=await drop(page,true)
  await click(page,submit)
  await expect(page.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
  expect(booked).toEqual([201])
  const old=await active()
  expect(old).toMatchObject({state:'BOOKED',caseId:proposal.caseId,startsAt:new Date(proposal.startsAt)})
  expect(await click(page,cancel,false)).toContain('إلغاء')
  expect(await active()).toEqual(old)
  await click(page,cancel)
  await expect(page.getByLabel('القضية الموثّقة')).toBeVisible()
  expect(booked).toEqual([201,200])
  expect(await active()).toBeNull()
  expect(await db.campusDirectorBooking.findUnique({where:{id:old!.id}})).toMatchObject({state:'CANCELLED',activeOwnerId:null,activeStartsAt:null})
  await page.unroute('**'+api)
  const next=await choose(page,1,2)
  expect(next.startsAt).not.toBe(proposal.startsAt)
  await click(page,submit)
  await expect(page.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
  const replacement=await active()
  expect(replacement).toMatchObject({caseId:next.caseId,startsAt:new Date(next.startsAt)})
  expect((await page.request.post(api,{data:{action:'cancel',bookingId:old!.id}})).status()).toBe(200)
  expect(await active()).toEqual(replacement)
})

test('other account cannot cancel or take a slot selected before another booking',async({page,browser})=>{
  await open(page)
  const other=await browser.newContext({baseURL:origin})
  try{
    const rival=await other.newPage()
    await open(rival,1)
    const proposal=await choose(page)
    expect((await rival.request.post(api,{data:proposal})).status()).toBe(409)
    await rival.getByLabel('القضية الموثّقة').selectOption({index:1})
    await rival.getByLabel('الموعد بتوقيت غزة').selectOption(proposal.startsAt)
    await rival.locator('textarea').fill('Other student')
    await click(page,submit)
    await expect(page.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
    const saved=await active()
    await click(rival,submit)
    await expect(rival.locator('main [role=alert]')).toContainText('أخذ شخص آخر الموعد')
    expect((await rival.request.post(api,{data:{action:'cancel',bookingId:saved!.id}})).status()).toBe(404)
    expect((await (await rival.request.get(api)).json()).booking).toBeNull()
    expect(await active()).toEqual(saved)
    expect(await active(1)).toBeNull()
  }finally{await other.close()}
})

test('dismiss cancellation without releasing the slot',async({page})=>{
  await open(page)
  await choose(page)
  await click(page,submit)
  await expect(page.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
  const saved=await active()
  const requests:string[]=[]
  page.on('request',r=>{if(r.url()===origin+api&&r.method()==='POST')requests.push(r.url())})
  expect.soft(await click(page,cancel,false)).toContain('إلغاء')
  await expect(page.getByRole('button',{name:'تحديث المواعيد'})).toBeEnabled()
  expect.soft(requests).toHaveLength(0)
  expect(await active()).toEqual(saved)
})
