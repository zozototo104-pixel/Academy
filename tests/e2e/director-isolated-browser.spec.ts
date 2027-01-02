import {expect,test,type BrowserContext} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {hashPassword} from '../../src/lib/password'

const enabled=process.env.AACT_DIRECTOR_BROWSER_PROOF==='1'
const pwd='Disposable-director-browser-fixture-17!'
const stamp=new Date('2026-12-18T08:00:00.000Z')
type Auth='STUDENT'|'ADMIN'
const account=(suffix:string,role:Auth)=>({id:'director-browser-'+suffix,email:'director-browser-'+suffix+'@example.test',role})
const learner=account('student','STUDENT'),reviewer=account('reviewer','ADMIN'),approver=account('approver','ADMIN'),unrelated=account('unrelated','STUDENT')
const participants=[learner,reviewer,approver,unrelated], ids=participants.map(row=>row.id)
const program='director-browser-program',appeal='director-browser-rejected'
const reviewExam='director-browser-review-exam',exceptional='director-browser-exceptional'
const privateReviewText='SYNTHETIC_GRADE_REMARK_NOT_IN_DIRECTOR_BRIEF'

async function auth(context:BrowserContext,actor:typeof learner){
  const r=await context.request.post('/api/auth/login',{data:{email:actor.email,password:pwd}})
  expect(r.ok(),'synthetic login failed: '+r.status()).toBeTruthy()
  expect((await r.json()).user.id).toBe(actor.id)
}
test('Director real browser on disposable database only',async({browser})=>{
  test.skip(!enabled,'only the opt-in disposable Director CI rehearsal')
  test.setTimeout(120_000)
  const origin=process.env.E2E_BASE_URL
  const url=process.env.DATABASE_URL
  const slot=process.env.AACT_DIRECTOR_BROWSER_SLOT
  if(process.env.CI!=='true'||process.env.BROWSER_JOURNEY_LOCAL!=='1'||origin!=='https://127.0.0.1:3443'||
    origin!==process.env.NEXT_PUBLIC_APP_URL||!url||url!==process.env.DIRECT_URL||!slot||!Number.isFinite(Date.parse(slot)))
    throw Error('Director rehearsal requires its loopback CI environment and configured synthetic slot')
  const dbUrl=new URL(url)
  if(dbUrl.protocol!=='postgresql:'||dbUrl.hostname!=='127.0.0.1'||dbUrl.port!=='5432'||dbUrl.pathname!=='/academy_audit_browser')
    throw Error('Director rehearsal must never target hosted or production data')
  const db=new PrismaClient({datasources:{db:{url}}})
  const contexts:BrowserContext[]=[]
  let verified=false
  try{
    const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
    if(target?.name!=='academy_audit_browser')throw Error('Unexpected database identity')
    verified=true
    await db.user.createMany({data:participants.map(row=>({...row,name:'Synthetic Director '+row.role,password:hashPassword(pwd),status:'ACTIVE',emailVerifiedAt:new Date()}))})
    await db.program.create({data:{id:program,slug:program,titleAr:'برنامج اختباري لمكتب المدير',category:'DIPLOMA',description:'Synthetic only'}})
    const enrollment=await db.enrollment.create({data:{userId:learner.id,programId:program,status:'ACTIVE'}})
    await db.reopenAppeal.create({data:{id:appeal,userId:learner.id,programId:program,enrollmentId:enrollment.id,
      semester:1,status:'REJECTED',reason:'Synthetic only',decisionDeadline:stamp,decidedAt:stamp}})
    await db.programExam.create({data:{id:reviewExam,programId:program,semester:1,title:'اختبار اصطناعي للمراجعة'}})
    await db.programExamAttempt.createMany({data:[
      {examId:reviewExam,userId:learner.id,status:'GRADED',appealStatus:'PENDING',score:61,appealResponse:privateReviewText},
      {examId:reviewExam,userId:unrelated.id,status:'GRADED',appealStatus:'REVIEWED',score:91,appealResponse:privateReviewText},
    ]})
    await db.exceptionalReview.create({data:{id:exceptional,userId:learner.id,programId:program,enrollmentId:enrollment.id,
      semester:1,status:'DECIDED',reason:privateReviewText,decisionNote:privateReviewText,decidedById:approver.id,
      createdAt:new Date(+stamp-1000),decidedAt:stamp}})
    for(const actor of participants){
      const context=await browser.newContext({baseURL:origin,ignoreHTTPSErrors:true})
      contexts.push(context)
      await auth(context,actor)
    }
    const [learnerContext,reviewerContext,approverContext,unrelatedContext]=contexts
    const teacher=await reviewerContext.newPage(),student=await learnerContext.newPage(),admin=await approverContext.newPage()
    await teacher.goto('/campus/director/recommendations')
    await expect(teacher.getByText('ما في مقابلة مؤهلة الآن.',{exact:false})).toBeVisible()
    await student.goto('/campus/director')
    await student.getByLabel('القضية الموثّقة').selectOption({index:1})
    await student.getByLabel('الموعد بتوقيت غزة').selectOption(slot)
    await student.getByLabel('شو حابب تراجع في القرار؟').fill('هذه قضية اصطناعية لفحص رحلة المدير')
    student.once('dialog',async dialog=>{
      expect(dialog.type()).toBe('confirm')
      expect(dialog.message()).toContain('تأكيد حجز موعد')
      await dialog.accept()
    })
    await student.getByRole('button',{name:'احجز الموعد'}).click()
    await expect(student.getByRole('heading',{name:'غرفة الانتظار الخاصة'})).toBeVisible()
    await expect(student.getByRole('button',{name:'ادخل إلى المكتب'})).toBeDisabled()
    const own=await db.campusDirectorBooking.findUniqueOrThrow({where:{activeOwnerId:learner.id}})
    const endedBase=new Date()
    const past=new Date(endedBase.getTime()-2000)
    // Time fixture only: do not fake entry, messages, recommendation, notice, or decision.
    await db.campusDirectorBooking.update({where:{id:own.id},data:{
      startsAt:past,activeStartsAt:past,endsAt:new Date(endedBase.getTime()+12*60_000),
    }})
    // Check the actual reviewer screen before the student joins, not just the API response.
    await teacher.reload()
    const teacherChat=teacher.getByRole('region',{name:'المقابلة الكتابية الخاصة'})
    const studentChat=student.getByRole('region',{name:'المقابلة الكتابية الخاصة'})
    await expect(teacher.getByText('بانتظار صاحب القضية · للتهيّؤ فقط',{exact:false})).toBeVisible()
    await expect(teacher.locator('summary').filter({hasText:'إعادة فتح · الفصل 1'})).toBeVisible()
    await expect(teacherChat).toHaveCount(0)
    await expect(teacher.getByRole('button',{name:'إرسال التوصية للمراجعة'})).toHaveCount(0)
    console.log('DIRECTOR_REVIEWER_PREP_UI: matched brief visible before entry, without chat or recommendation')
    await student.reload()
    await student.getByRole('button',{name:'ادخل إلى المكتب'}).click()
    await expect(teacherChat).toBeVisible({timeout:35_000})
    await expect(studentChat).toBeVisible()
    await teacher.locator('summary').filter({hasText:'إعادة فتح · الفصل 1'}).click()
    const evidence=teacher.getByRole('region',{name:'حالات المراجعة الأكاديمية'})
    await expect(evidence).toBeVisible()
    await expect(evidence.getByText('مراجعة درجة الفصل · معلّقة',{exact:true})).toBeVisible()
    await expect(evidence.getByText('مراجعة استثنائية · سُجّل قرار نصي',{exact:true})).toBeVisible()
    await expect(evidence.getByText('مراجعة درجة الفصل · تمت المراجعة',{exact:true})).toHaveCount(0)
    await expect(teacher.getByText(privateReviewText,{exact:false})).toHaveCount(0)
    await expect(student.getByRole('region',{name:'حالات المراجعة الأكاديمية'})).toHaveCount(0)
    const path='/api/campus/director/interview?booking='+own.id
    expect((await unrelatedContext.request.get(path)).status()).toBe(404)
    const text='رسالة اصطناعية لا تتكرر'
    const sending=student.waitForRequest(req=>req.method()==='POST'&&req.url().includes('/api/campus/director/interview?booking='))
    await studentChat.getByLabel('رسالتك').fill(text)
    await studentChat.getByRole('button',{name:'أرسل'}).click()
    const submitted=(await sending).postDataJSON()
    await expect(teacherChat.getByText(text,{exact:true})).toHaveCount(1,{timeout:35_000})
    expect((await learnerContext.request.post(path,{data:submitted})).status()).toBe(200)
    await expect(teacherChat.getByText(text,{exact:true})).toHaveCount(1)
    await expect.poll(()=>db.campusDirectorInterviewMessage.count({where:{bookingId:own.id,body:text}})).toBe(1)
    await teacherChat.getByLabel('رسالتك').fill('رد المراجع الاصطناعي')
    await teacherChat.getByRole('button',{name:'أرسل'}).click()
    await expect(studentChat.getByText('رد المراجع الاصطناعي')).toBeVisible({timeout:35_000})
    const draft=teacher.getByLabel('مبررات التوصية للمسؤول')
    await draft.fill('مسودة توصية اصطناعية تبقى عند انتهاء الموعد')
    await student.getByRole('button',{name:'إنهاء الزيارة'}).click()
    await expect(teacherChat).toHaveCount(0,{timeout:35_000})
    await expect(draft).toHaveValue('مسودة توصية اصطناعية تبقى عند انتهاء الموعد')
    await teacher.getByRole('button',{name:'إرسال التوصية للمراجعة'}).click()
    await expect(teacher.getByText('سُجلت التوصية للمسؤول المخوّل.',{exact:false})).toBeVisible()
    const rec=await db.campusDirectorRecommendation.findUniqueOrThrow({where:{bookingId:own.id}})
    expect(await db.notification.count({where:{userId:approver.id,link:'/campus/director/recommendations/'+rec.id}})).toBe(1)
    await admin.goto('/admin?tab=director-recommendations&recommendation='+rec.id)
    await admin.getByRole('button',{name:'اعتمد التوصية فقط'}).click()
    await expect(admin.getByRole('complementary',{name:'التوصية المحددة'}).getByText('معتمدة ولم تُنفّذ',{exact:true})).toBeVisible()
    expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:appeal}})).status).toBe('REJECTED')
    await student.getByRole('button',{name:'تحقّق من القرار الحالي'}).click()
    await expect(student.getByText('الرفض السابق ما زال القرار الرسمي',{exact:false})).toBeVisible()
    const ownerLink='/campus/director?decision='+rec.id
    expect(await db.notification.count({where:{userId:learner.id,link:ownerLink}})).toBe(1)
    await student.goto(ownerLink)
    await expect(student.getByText('الرفض السابق ما زال القرار الرسمي',{exact:false})).toBeVisible()
    const reopen=student.getByRole('button',{name:'تقديم التماس إعادة فتح جديد'})
    await expect(reopen).toBeVisible()
    await reopen.click()
    await expect(student.getByRole('button',{name:'تقديم الالتماس',exact:true})).toBeVisible()
    await expect(student.getByRole('region',{name:'مراجعة درجات الامتحانات'})).toHaveCount(0)
    expect(await db.reopenAppeal.count({where:{userId:learner.id,programId:program}})).toBe(1)
    await admin.goto('/campus/director/recommendations/'+rec.id)
    await admin.getByRole('button',{name:'تحقّق من قرار إعادة النظر الرسمي'}).click()
    await expect(admin.getByText('لم نجد قرار موافقة رسميًا جديدًا',{exact:false})).toBeVisible()
    expect((await db.campusDirectorRecommendation.findUniqueOrThrow({where:{id:rec.id}})).executionRef).toBeNull()
    // Only after proving that approval did not change the source record,
    // explicitly submit a new official request from the owned browser.
    const reconsideration='Synthetic new reason for isolated reopening proof'
    await student.getByPlaceholder('اكتب سبب التأخر باختصار ووضوح...').fill(reconsideration)
    const [filed]=await Promise.all([
      student.waitForResponse(r=>new URL(r.url()).pathname==='/api/reopen-appeals' && r.request().method()==='POST'),
      student.getByRole('button',{name:'تقديم الالتماس',exact:true}).click(),
    ])
    expect(filed.status()).toBe(200)
    const successor=await db.reopenAppeal.findFirstOrThrow({where:{userId:learner.id,programId:program,id:{not:appeal}}})
    expect(successor).toMatchObject({userId:learner.id,programId:program,enrollmentId:enrollment.id,
      semester:1,unitId:null,status:'PENDING',reason:reconsideration})
    expect(await db.reopenAppeal.count({where:{userId:learner.id,programId:program}})).toBe(2)
    expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:appeal}})).status).toBe('REJECTED')
    expect(await db.notificationOutbox.count({where:{idempotencyKey:'reopen-appeal-created:'+successor.id}})).toBe(1)
    console.log('DIRECTOR_ACADEMIC_STATUS_UI: scoped statuses visible to reviewer; private review details omitted')
    console.log('DIRECTOR_OFFICIAL_RESUBMISSION: new pending appeal saved; original rejection preserved')
    console.log('DIRECTOR_BROWSER_DISPOSABLE: actual logins, delayed arrival, text replay, draft, notice, approval and unchanged appeal passed')
  }finally{
    for(const c of contexts)await c.close()
    if(verified){
      await db.campusDirectorRecommendation.deleteMany({where:{ownerId:{in:ids}}})
      await db.campusDirectorBooking.deleteMany({where:{ownerId:{in:ids}}})
      await db.notification.deleteMany({where:{userId:{in:ids}}})
      const ownedAppeals=await db.reopenAppeal.findMany({
        where:{userId:{in:ids},programId:program},select:{id:true},
      })
      await db.notificationOutbox.deleteMany({where:{idempotencyKey:{in:ownedAppeals.flatMap(({id})=>[
        'reopen-appeal-created:'+id,'reopen-appeal-created-sup:'+id,
      ])}}})
      await db.reopenAppeal.deleteMany({where:{userId:{in:ids},programId:program}})
      await db.exceptionalReview.deleteMany({where:{id:exceptional,userId:learner.id,programId:program}})
      await db.programExamAttempt.deleteMany({where:{examId:reviewExam,userId:{in:ids}}})
      await db.programExam.deleteMany({where:{id:reviewExam,programId:program}})
      await db.enrollment.deleteMany({where:{programId:program}})
      await db.program.deleteMany({where:{id:program}})
      await db.user.deleteMany({where:{id:{in:ids}}})
    }
    await db.$disconnect()
  }
})
