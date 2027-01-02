import {test,expect,type Page} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'
import {supervisorServiceHref} from '../../src/lib/supervisor-service-target'

const origin='http://127.0.0.1:3483'
const url=process.env.STAFF_BROWSER_TEST_DB || ''
const db=new PrismaClient({datasources:{db:{url}}})
const id=randomUUID().replaceAll('-','')
const old='staff-old-'+id, next='staff-next-'+id, student='staff-student-'+id
const program='staff-program-'+id, other='staff-other-'+id
const oldApp='staff-application-old-'+id, newApp='staff-application-new-'+id, otherApp='staff-application-other-'+id
const series='staff-series-'+id, lecture='staff-lecture-'+id
const cookies=[randomUUID(),randomUUID()]
const name='طالب تبديل التكليف', lectureName='محاضرة تبديل الموعد'
const startsAt=new Date(Date.now()+24*3600000)
let ready=false
test.use({timezoneId:'UTC'})

test.beforeEach(async({baseURL})=>{
  ready=false
  const targetDb=new URL(url)
  if(baseURL!==origin||process.env.NEXT_PUBLIC_APP_URL!==origin||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url||process.env.STAFF_BROWSER_DB_TEST!=='1'||process.env.VERCEL_ENV!=='preview'||targetDb.hostname!=='127.0.0.1'||targetDb.pathname!=='/academy_staff_official_qa')
    throw Error('Disposable loopback staff browser database required')
  const [{name:actual}]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  const fixtureRows=await Promise.all([db.user.count(),db.program.count(),db.admissionApplication.count(),db.enrollment.count(),db.lectureSeries.count(),db.lectureSession.count()])
  if(actual!=='academy_staff_official_qa'||fixtureRows.some(Boolean))throw Error('Fixture database must be empty')
  await db.user.createMany({data:[old,next,student].map((userId,i)=>({id:userId,email:userId+'@example.invalid',name:'اختبار '+i,password:'fixture-only',role:i===2?'STUDENT':'SUPERVISOR',status:'ACTIVE',emailVerifiedAt:new Date()}))})
  for(let i=0;i<2;i++)await db.session.create({data:{userId:[old,next][i],token:createHash('sha256').update(cookies[i]).digest('hex'),expiresAt:new Date(Date.now()+3600000)}})
  await db.program.createMany({data:[program,other].map(p=>({id:p,slug:p,titleAr:p===program?'برنامج التكليف':'برنامج آخر',description:'Fixture',category:'DIPLOMA',active:true}))})
  const application=(appId:string,p:string,supervisorId:string,at:Date)=>({id:appId,reference:appId,userId:student,programId:p,supervisorId,supervisorAt:at,status:'SUPERVISOR_ASSIGNED',supervisionMode:'HUMAN',fullName:name,email:student+'@example.invalid',phone:'000',country:'TEST',education:'BACHELOR',program:p})
  await db.admissionApplication.createMany({data:[application(oldApp,program,old,new Date(Date.now()-3600000)),application(otherApp,other,old,new Date(Date.now()-3600000))]})
  await db.enrollment.create({data:{userId:student,programId:program,admissionId:oldApp,status:'ACTIVE',studyMode:'HUMAN_LECTURER'}})
  await db.lectureSeries.create({data:{id:series,programId:program,supervisorId:old,createdById:old,title:'سلسلة اختبار',durationMin:60}})
  await db.lectureSession.create({data:{id:lecture,seriesId:series,title:lectureName,startsAt,endsAt:new Date(+startsAt+3600000),lecturerId:old}})
  ready=true
})
test.afterEach(async()=>{
  if(ready){
    await db.lectureSession.deleteMany({where:{id:lecture}})
    await db.lectureSeries.deleteMany({where:{id:series}})
    await db.enrollment.deleteMany({where:{userId:student}})
    await db.admissionApplication.deleteMany({where:{id:{in:[oldApp,newApp,otherApp]}}})
    await db.session.deleteMany({where:{userId:{in:[old,next]}}})
    await db.user.deleteMany({where:{id:{in:[old,next,student]}}})
    await db.program.deleteMany({where:{id:{in:[program,other]}}})
  }
  ready=false
})
test.afterAll(async()=>{ await db.$disconnect() })
async function enter(page:Page,which:0|1,section=''){
  await page.context().addCookies([{name:'aact_session',url:origin,httpOnly:true,value:cookies[which]}])
  await page.route('**/api/monitoring/csp',route=>route.fulfill({status:204}))
  await page.goto(origin+'/campus/counter/supervisor'+(section?'?section='+section:''),{waitUntil:'domcontentloaded'})
  await expect(page.getByRole('heading',{name:'مركز الإشراف الأكاديمي والمتابعة'})).toBeVisible()
}

test('supervisor 503 hides stale card, explains read failure and recovers on retry',async({page,browser})=>{
  await enter(page,0)
  await expect(page.getByText('الطلاب تحت الإشراف (2)')).toBeVisible()
  await db.admissionApplication.create({data:{id:newApp,reference:newApp,userId:student,programId:program,supervisorId:next,supervisorAt:new Date(),status:'SUPERVISOR_ASSIGNED',supervisionMode:'HUMAN',fullName:name,email:student+'@example.invalid',phone:'000',country:'TEST',education:'BACHELOR',program}})
  let rejected=false
  await page.route('**/api/supervisor/students',async route=>{
    if(rejected)return route.continue()
    rejected=true
    await route.fulfill({status:503,json:{code:'SUPERVISOR_SCOPE_CHANGED',error:'تغيّر نطاق الإشراف؛ أعد المحاولة'}})
  })
  await page.getByRole('button',{name:'تحديث',exact:true}).first().click()
  await expect(page.locator('#supervisor-student-card')).toHaveCount(0)
  await expect(page.getByText('تعذر التحقق من قائمة طلابك الحالية. أعد المحاولة لتحميل القائمة من السجل الرسمي.')).toBeVisible()
  await expect(page.getByText(/لا يوجد طلاب معيّنون لك/)).toHaveCount(0)
  await page.unroute('**/api/supervisor/students')
  await page.getByRole('button',{name:'إعادة المحاولة',exact:true}).click()
  await expect(page.getByText('الطلاب تحت الإشراف (1)')).toBeVisible()
  await expect(page.getByText('تعذر التحقق من قائمة طلابك الحالية. أعد المحاولة لتحميل القائمة من السجل الرسمي.')).toHaveCount(0)
  const stalePage=await browser.newPage()
  try{
    await stalePage.context().addCookies([{name:'aact_session',url:origin,httpOnly:true,value:cookies[0]}])
    await stalePage.goto(origin+supervisorServiceHref({studentId:student,programId:program,admissionId:oldApp},'students'),{waitUntil:'domcontentloaded'})
    await expect(stalePage.getByText(/الطالب والبرنامج غير متاحين/)).toBeVisible()
  }finally{await stalePage.close()}
  const newPage=await browser.newPage()
  try{
    await newPage.context().addCookies([{name:'aact_session',url:origin,httpOnly:true,value:cookies[1]}])
    await newPage.route('**/api/monitoring/csp',route=>route.fulfill({status:204}))
    await newPage.goto(origin+supervisorServiceHref({studentId:student,programId:program,admissionId:newApp},'students'),{waitUntil:'domcontentloaded'})
    await expect(newPage.getByText('الطلاب تحت الإشراف (1)')).toBeVisible()
    expect((await newPage.request.get(origin+'/api/supervisor/students')).status()).toBe(200)
  }finally{await newPage.close()}
})

test('assigned lecturer sees only the changed official meeting and schedule',async({page,browser})=>{
  await enter(page,0,'lectures')
  await expect(page.getByRole('heading',{name:'محاضراتي ولقاءات طلابي'})).toBeVisible()
  await page.getByRole('button',{name:/برنامج التكليف/}).first().click()
  await expect(page.getByText(lectureName)).toBeVisible()
  await db.admissionApplication.create({data:{id:newApp,reference:newApp,userId:student,programId:program,supervisorId:next,supervisorAt:new Date(),status:'SUPERVISOR_ASSIGNED',supervisionMode:'HUMAN',fullName:name,email:student+'@example.invalid',phone:'000',country:'TEST',education:'BACHELOR',program}})
  const moved=new Date(+startsAt+3600000)
  await db.lectureSession.update({where:{id:lecture},data:{lecturerId:next,startsAt:moved,endsAt:new Date(+moved+3600000)}})
  await page.getByRole('button',{name:'تحديث',exact:true}).last().click()
  await expect(page.getByText(lectureName)).toHaveCount(0)
  const oldList=await (await page.request.get(origin+'/api/admin/lectures/sessions/list?programId='+program)).json()
  expect(oldList.sessions.map((s:{id:string})=>s.id)).not.toContain(lecture)
  const newPage=await browser.newPage()
  try{
    await enter(newPage,1,'lectures')
    await newPage.getByRole('button',{name:/برنامج التكليف/}).first().click()
    await expect(newPage.getByText(lectureName)).toBeVisible()
    const session=await (await newPage.request.get(origin+'/api/admin/lectures/sessions/list?programId='+program)).json()
    expect(session.sessions).toEqual(expect.arrayContaining([expect.objectContaining({id:lecture,startsAt:moved.toISOString()})]))
    const dateText=await newPage.evaluate(date=>new Intl.DateTimeFormat('ar',{weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'UTC'}).format(new Date(date)),moved.toISOString())
    await expect(newPage.getByText(dateText,{exact:false})).toBeVisible()
  }finally{await newPage.close()}
})
