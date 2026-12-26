import {test,expect,type Page} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'

const origin='http://127.0.0.1:3479',api='/api/campus/office'
const url='postgresql://sup_fixture:supervisor_fixture_only@127.0.0.1:5447/supervisor_fixture'
const db=new PrismaClient({datasources:{db:{url}}})
const ids=Array.from({length:4},()=>randomUUID()),tokens=ids.map(()=>randomUUID())
const programId=randomUUID(),other=randomUUID(),name='برنامج التجربة'
const slot=new Date(Math.ceil(Date.now()/60000)*60000+3600000).toISOString()
const later=new Date(+new Date(slot)+3600000).toISOString()
const line=()=>db.campusOfficeLine.findFirst({where:{visitor:ids[0],host:ids[2],scope:'advisor'}})
const count=()=>db.supervisorChannelMessage.count({where:{studentId:ids[0]}})
let ready=false

test.beforeAll(async({baseURL})=>{
  if(baseURL!==origin||process.env.NEXT_PUBLIC_APP_URL!==origin||process.env.DATABASE_URL!==url||
    process.env.DIRECT_URL!==url||process.env.SUPERVISOR_DB_TEST!=='1'||process.env.VERCEL_ENV!=='preview')
    throw Error('Run only in the disposable local supervisor fixture')
  const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  if(target.name!=='supervisor_fixture'||await db.user.count())throw Error('Expected an empty database')
  for(const id of [programId,other])await db.program.create({data:{id,slug:id,titleAr:id===programId?name:'برنامج آخر',description:'Synthetic',category:'DIPLOMA'}})
  for(const i of [2,3,0,1]){
    const userId=ids[i],email=userId+'@example.test'
    await db.user.create({data:{id:userId,email,name:'Fixture '+i,password:'disabled',role:i<2?'STUDENT':'SUPERVISOR',status:'ACTIVE',emailVerifiedAt:new Date()}})
    await db.session.create({data:{userId,token:createHash('sha256').update(tokens[i]).digest('hex'),expiresAt:new Date(Date.now()+3600000)}})
    if(i>=2)continue
    await db.enrollment.create({data:{userId,programId,status:'ACTIVE'}})
    for(const p of [other,programId])await db.admissionApplication.create({data:{
      userId,email,programId:p,program:p===programId?name:'برنامج آخر',reference:randomUUID(),fullName:'Fixture '+i,
      education:'HIGH_SCHOOL',country:'TEST',phone:'000',supervisorId:p===programId?ids[2]:ids[3],
      supervisionMode:'HUMAN',status:'SUPERVISOR_ASSIGNED',supervisorAt:new Date()}})
  }
  ready=true
})
test.afterEach(async()=>{
  if(!ready)return
  await db.campusOfficeLine.deleteMany({where:{visitor:{in:ids}}})
  await db.supervisorChannelMessage.deleteMany({where:{studentId:{in:ids}}})
})
test.afterAll(async()=>{
  try{
    if(ready){
      await db.admissionApplication.deleteMany({where:{userId:{in:ids}}})
      await db.enrollment.deleteMany({where:{userId:{in:ids}}})
      await db.user.deleteMany({where:{id:{in:ids}}})
      await db.program.deleteMany({where:{id:{in:[programId,other]}}})
    }
  }finally{await db.$disconnect()}
})

async function login(page:Page,i:number){
  await page.context().addCookies([{name:'aact_session',url:origin,httpOnly:true,value:tokens[i]}])
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
}
async function office(page:Page,i=0){
  await login(page,i)
  await page.goto(origin+'/campus#directory',{waitUntil:'domcontentloaded'})
  await page.getByRole('button',{name:'خريطة المقر والقاعات'}).click({timeout:45000})
  const map=page.locator('#campus-map')
  await map.getByRole('button',{name:'الثاني · الأنشطة'}).click()
  await map.getByRole('button',{name:/الاجتماعات/}).first().click()
  await map.getByRole('button',{name:'انتقل الآن'}).click()
  const picker=page.getByText('اختر البرنامج لدخول القاعة')
  const room=page.locator('dialog[data-campus-window="room"]')
  await expect(picker.or(room).first()).toBeVisible()
  if(await picker.isVisible())await page.getByRole('button',{name:new RegExp(name)}).click()
  await page.getByRole('button',{name:i===2?'مراجعة الطلب وفتح المكتب':'تحديد موعد مع المشرف'}).click({timeout:15000})
  await expect(page.getByRole('dialog',{name:'المكتب المباشر'})).toBeVisible()
}
async function post(page:Page,action:string,id='',time=slot){
  return page.request.post(origin+api,{headers:{'sec-fetch-site':'same-origin'},data:{action,id,time,tab:randomUUID(),view:'campus'}})
}
async function target(page:Page){
  const data=await (await post(page,'poll')).json()
  expect(data.cards.map((c:{program:string})=>c.program)).toEqual([programId])
  return data.cards[0].id as string
}
const cancel='إلغاء الموعد',approve='تأكيد الموعد',book='طلب موعد'
async function decide(page:Page,label:string,accept=true){
  let prompt=''
  page.once('dialog',async dialog=>{prompt=dialog.message();await (accept?dialog.accept():dialog.dismiss())})
  await page.getByRole('dialog',{name:'المكتب المباشر'}).getByRole('button',{name:label,exact:true}).click()
  if(!prompt){
    const expected=label===approve?'confirmed':null
    if(label!==book)await expect.poll(async()=> (await line())?.booking).toBe(expected)
    throw Error('No confirmation for '+label+'; database booking='+String((await line())?.booking))
  }
  expect(prompt).toContain(name)
}
async function fill(page:Page,time=slot){
  await page.locator('dialog[open] input[type=datetime-local]').fill(time.slice(0,16))
}
test.use({timezoneId:'UTC'})
test('student and assigned supervisor explicitly decide, cancellation releases only after consent',async({page,browser})=>{
  await office(page)
  await fill(page)
  await decide(page,book,false)
  expect(await line()).toBeNull()
  await decide(page,book)
  await expect.poll(async()=> (await line())?.booking).toBe('requested')
  const host=await browser.newPage({timezoneId:'UTC'})
  try{
    await office(host,2)
    await decide(host,approve,false)
    expect((await line())?.booking).toBe('requested')
    await decide(host,approve)
    await expect.poll(async()=> (await line())?.booking).toBe('confirmed')
    await expect(page.getByRole('dialog',{name:'المكتب المباشر'}).getByText(/موعد مؤكد ·/)).toBeVisible()
    await decide(page,cancel,false)
    expect((await line())?.booking).toBe('confirmed')
    await decide(page,cancel)
    await expect.poll(async()=> (await line())?.booking).toBeNull()
    expect(await count()).toBe(3)
  }finally{await host.close()}
})

test('different account, programme and supervisor cannot act, conflicting approvals serialize',async({page,browser})=>{
  const pages=[page]
  try{
    for(const i of [0,1,2,3]){
      if(i)pages.push(await browser.newPage())
      await login(pages[i],i)
    }
    const a=await target(page),b=await target(pages[1])
    const unregistered=await db.admissionApplication.findFirstOrThrow({where:{userId:ids[0],programId:other}})
    const forbidden=createHash('sha256').update(JSON.stringify([ids[0],ids[3],'advisor',unregistered.id])).digest('hex')
    expect((await post(page,'book',forbidden)).status()).toBe(409)
    expect((await post(pages[1],'book',a)).status()).toBe(409)
    expect(await line()).toBeNull()
    expect((await post(page,'book',a)).status()).toBe(200)
    expect((await post(pages[1],'book',b)).status()).toBe(200)
    for(const [i,action] of [[0,'approve'],[3,'approve'],[1,'cancelBooking']] as const)
      expect((await post(pages[i],action,a)).status()).toBe(409)
    const results=await Promise.all([a,b].map(id=>post(pages[2],'approve',id)))
    expect(results.map(r=>r.status()).sort()).toEqual([200,409])
    expect(await db.campusOfficeLine.count({where:{host:ids[2],booking:'confirmed'}})).toBe(1)
    expect(await db.campusOfficeLine.count({where:{host:ids[2],booking:'requested'}})).toBe(1)
    expect(await db.supervisorChannelMessage.count()).toBe(3)
  }finally{for(const p of pages.slice(1))await p.close()}
})

test('lost request and lost response, two tabs, replay and stale cancellation after change',async({page,context})=>{
  await office(page)
  const tab=await context.newPage()
  await office(tab)
  await fill(tab,later)
  await fill(page)
  let calls=0
  await page.route('**'+api,async route=>{
    if(route.request().postDataJSON().action!=='book')return route.fallback()
    if(++calls===2)expect((await route.fetch({headers:{...route.request().headers(),'sec-fetch-site':'same-origin'}})).status()).toBe(200)
    await route.abort()
  })
  await decide(page,book)
  await expect(page.getByRole('dialog',{name:'المكتب المباشر'}).getByRole('alert')).toBeVisible()
  expect(await line()).toBeNull()
  await decide(page,book)
  await expect(page.getByRole('button',{name:cancel,exact:true})).toBeVisible()
  expect(calls).toBe(2)
  const saved=await line()
  expect(saved?.appointment?.toISOString()).toBe(slot)
  const id=saved!.id
  expect((await post(tab,'book',id,later)).status()).toBe(409)
  expect((await post(tab,'book',id)).status()).toBe(200)
  expect(await count()).toBe(1)
  await decide(page,cancel)
  await expect.poll(async()=> (await line())?.booking).toBeNull()
  await page.unroute('**'+api)
  await fill(page,later)
  await decide(page,book)
  await expect.poll(async()=> (await line())?.appointment?.toISOString()).toBe(later)
  expect((await post(tab,'cancelBooking',id,slot)).status()).toBe(409)
  expect((await line())?.appointment?.toISOString()).toBe(later)
  expect(await count()).toBe(3)
})

test('a pending request cannot be approved after loss of enrollment or reassignment',async({page,browser})=>{
  await login(page,0)
  const id=await target(page)
  expect((await post(page,'book',id)).status()).toBe(200)
  const host=await browser.newPage()
  const where={userId:ids[0],programId}
  try{
    await login(host,2)
    await db.enrollment.updateMany({where,data:{status:'CANCELLED'}})
    expect((await post(host,'approve',id)).status()).toBe(409)
    await db.enrollment.updateMany({where,data:{status:'ACTIVE'}})
    await db.admissionApplication.updateMany({where,data:{supervisorId:ids[3]}})
    expect((await post(host,'approve',id)).status()).toBe(409)
    expect((await line())?.booking).toBe('requested')
    expect(await count()).toBe(1)
  }finally{
    await db.enrollment.updateMany({where,data:{status:'ACTIVE'}})
    await db.admissionApplication.updateMany({where,data:{supervisorId:ids[2]}})
    await host.close()
  }
})
