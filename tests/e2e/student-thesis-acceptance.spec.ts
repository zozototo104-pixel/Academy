// Official research employee journey, only on fresh disposable built Next and PostgreSQL.
import { test, expect, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'

const origin = 'https://127.0.0.1:3200'
const database = 'postgresql://campus_thesis_local@127.0.0.1:55551/campus_thesis_fixture'
const enabled = process.env.CAMPUS_THESIS_ACCEPTANCE_LOCAL === '1'
test.skip(!enabled, 'requires dedicated disposable research acceptance runner')
const db = new PrismaClient({ datasources: { db: { url: database } } })
test.use({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, serviceWorkers: 'block' })
test.beforeAll(async () => {
  expect([process.env.E2E_BASE_URL,process.env.NEXT_PUBLIC_APP_URL,process.env.DATABASE_URL,process.env.DIRECT_URL]).toEqual([origin,origin,database,database])
  expect(process.env.AI_AUTO_MODE_ENABLED).toBe('false')
  for (const key of ['SMTP_HOST','AACT_S3_ENDPOINT','AACT_S3_ACCESS_KEY_ID','STRIPE_SECRET_KEY','PAYPAL_CLIENT_SECRET','OPENAI_API_KEY','GEMINI_API_KEY','VERCEL_AUTOMATION_BYPASS_SECRET']) expect(process.env[key]).toBeFalsy()
  const [identity] = await db.$queryRaw<{ name:string; username:string }[]>`SELECT current_database() AS name, current_user AS username`
  expect(identity).toEqual({name:'campus_thesis_fixture',username:'campus_thesis_local'})
  expect(await db.user.count()).toBe(0)
})
test.afterAll(async()=>{if(enabled)await db.$disconnect()})
async function actor(role:'ADMIN'|'STUDENT'|'SUPERVISOR',name:string) {
  const token=randomUUID()
  const user=await db.user.create({data:{name,role,status:'ACTIVE',email:randomUUID()+'@example.invalid',password:randomUUID(),emailVerifiedAt:new Date(),sessions:{create:{token:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+3600000)}}}})
  return {user, login:(page:Page)=>page.context().addCookies([{url:origin,name:'aact_session',value:token,httpOnly:true,secure:true,sameSite:'Lax'}])}
}

const titleA='بحث اصطناعي أ', titleB='بحث اصطناعي ب'
test('research office official iframe: scheduled date, transient read-only, revocation and actual account switch',async({browser})=>{
  test.setTimeout(240_000)
  const admin=await actor('ADMIN','إدارة اختبار')
  const supervisor=await actor('SUPERVISOR','مشرف اختبار')
  const studentA=await actor('STUDENT','طالب اختبار أ')
  const studentB=await actor('STUDENT','طالب اختبار ب')
  const program=await db.program.create({data:{slug:randomUUID(),titleAr:'برنامج اختبار البحث',description:'Synthetic only',category:'MASTERS',price:0,semestersCount:1,maxStudyDays:180,active:true,academicApproved:true,academicReadinessStatus:'APPROVED',registrationStatus:'OPEN'}})
  const date=new Date(Date.now()+7*86_400_000)
  const exam=await db.programExam.create({data:{programId:program.id,title:'اختبار اصطناعي',semester:1,status:'READY',totalPoints:100}})
  async function registration(owner:typeof studentA,title:string){
    const admission=await db.admissionApplication.create({data:{reference:randomUUID(),fullName:owner.user.name,email:owner.user.email,userId:owner.user.id,phone:'000',country:'TEST',education:'BACHELOR',program:program.titleAr,programId:program.id,status:'THESIS',supervisorId:supervisor.user.id,supervisionMode:'HUMAN',supervisorAt:new Date(),approvedAt:new Date(),thesisDeadline:new Date(Date.now()+30*86_400_000)}})
    const enrollment=await db.enrollment.create({data:{userId:owner.user.id,programId:program.id,admissionId:admission.id,status:'ACTIVE',studyMode:'AI_SELF_STUDY'}})
    await db.enrollmentRulesSnapshot.create({data:{enrollmentId:enrollment.id,userId:owner.user.id,programId:program.id,weightsJson:JSON.stringify({final_exam:80,thesis:20}),weightSource:'academic_profile',requirementsJson:JSON.stringify({semestersCount:1,requiredComponents:['final_exam','thesis']})}})
    await db.enrollmentSemesterState.create({data:{enrollmentId:enrollment.id,semester:1,status:'CLOSED',openedAt:new Date(Date.now()-86_400_000),closedAt:new Date(),result:'PASSED',approvedScore:85}})
    await db.semesterResultApproval.create({data:{enrollmentId:enrollment.id,semester:1,status:'APPROVED',score:85,decidedById:admin.user.id,decidedAt:new Date()}})
    await db.programExamAttempt.create({data:{examId:exam.id,userId:owner.user.id,status:'GRADED',score:85,passed:true,submittedAt:new Date()}})
    const thesis=await db.thesisSubmission.create({data:{userId:owner.user.id,admissionId:admission.id,title,abstract:'Synthetic fixture only',status:'SCHEDULED',defenseDate:date,defenseMode:'ACADEMY',fileVersion:1}})
    await db.defenseSession.create({data:{thesisId:thesis.id,admissionId:admission.id,fileVersion:1,planVersion:0,attempt:1,title,scheduledAt:date,mode:'ACADEMY',state:'SCHEDULED',createdById:admin.user.id}})
    return {admission,enrollment,thesis}
  }
  const a=await registration(studentA,titleA)
  const b=await registration(studentB,titleB)
  const snapshot=await db.thesisSubmission.findMany({orderBy:{id:'asc'},select:{id:true,userId:true,admissionId:true,title:true,status:true,defenseDate:true,fileVersion:true}})
  const contexts=await Promise.all([browser.newContext({baseURL:origin,ignoreHTTPSErrors:true,serviceWorkers:'block'}),browser.newContext({baseURL:origin,ignoreHTTPSErrors:true,serviceWorkers:'block'})])
  const [contextA,contextB]=contexts
  const page=await contextA.newPage(), pageB=await contextB.newPage()
  try {
    for(const context of contexts)await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      return url.origin===origin||url.protocol==='blob:'?route.continue():route.abort()
    })
    await studentA.login(page); await studentB.login(pageB)
    expect((await (await page.request.get('/api/auth/me')).json()).user.id).toBe(studentA.user.id)
    expect((await (await pageB.request.get('/api/auth/me')).json()).user.id).toBe(studentB.user.id)
    const dialog=page.locator('dialog[data-campus-window="service"]')
    const frame=dialog.frameLocator('iframe[name="academy-campus-service"]')
    const room=frame.getByRole('button',{name:/دخول قاعة المناقشة/})
    const original=frame.getByText(titleA,{exact:true}).first()
    const open=async()=>{
      // A hash navigation to the already-open campus is same-document;
      // close the visible service using its actual return control first.
      if(await dialog.count()){
        await dialog.getByRole('button',{name:'إغلاق والعودة للمقر',exact:true}).click()
        await expect(dialog).toHaveCount(0)
      }
      if(new URL(page.url()).pathname==='/campus'){
        // Leaving the service retains the research dialogue and its desk
        // hash. Reloading that hash reopens the dialogue automatically
        // and detaches the transient directory buttons. Return through
        // the actual dialogue control before retesting the directory path.
        if(new URL(page.url()).hash==='#desk=research'){
          await page.getByRole('button',{name:'العودة إلى الدليل',exact:true}).click()
        }
        await expect(page).toHaveURL(/\/campus#directory$/)
        await expect(page.getByRole('heading',{name:'دليل مكاتب الأكاديمية',exact:true})).toBeVisible()
        await page.reload({waitUntil:'domcontentloaded'})
      }else{
        await page.goto('/campus#directory',{waitUntil:'domcontentloaded'})
      }
      expect((await (await page.request.get('/api/auth/me')).json()).user.id).toBe(studentA.user.id)
      await page.getByRole('button',{name:/^مسؤولة البحوث والشهادات/}).first().click()
      await page.getByRole('tab',{name:'خيارات الموظف'}).click()
      const tab=page.getByRole('tabpanel')
      const link=tab.getByRole('link',{name:'بحث التخرج',exact:true})
      if(!await link.isVisible()) {
        const summary=tab.locator('details:has(a[href$="?tab=thesis"]) > summary')
        if(await summary.count()===1)await summary.click()
      }
      await expect(link).toBeVisible()
      const official=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/thesis'&&new URL(r.url()).searchParams.get('admissionId')===a.admission.id&&r.request().method()==='GET'&&r.status()===200)
      await link.click()
      await expect(dialog).toBeVisible()
      const src=await dialog.locator('iframe').getAttribute('src')
      const scoped=new URL(src!,origin)
      expect([scoped.pathname,scoped.searchParams.get('programId')]).toEqual(['/campus/counter/thesis',program.id])
      expect(new URL(page.url()).pathname).toBe('/campus')
      const record=await (await official).json()
      expect(record.admission.id).toBe(a.admission.id)
      expect(record.thesis).toMatchObject({id:a.thesis.id,title:titleA,defenseDate:date.toISOString()})
      await expect(frame.getByRole('heading',{name:'بحث التخرج والمناقشة · '+program.titleAr,exact:true,level:1})).toBeVisible()
      await expect(frame.getByRole('heading',{name:'بحث التخرج والمناقشة',exact:true,level:3})).toBeVisible()
      await expect(original).toBeVisible()
      await expect(frame.getByText(/الموعد:/)).toBeVisible()
      await expect(room).toBeEnabled()
      await expect(frame.getByText(titleB,{exact:true})).toHaveCount(0)
    }
    const fault=async(status:number)=>{
      await page.route('**/api/thesis?*',async route=>{
        const url=new URL(route.request().url())
        if(url.pathname==='/api/thesis'&&url.searchParams.get('admissionId')===a.admission.id&&route.request().method()==='GET')
          return route.fulfill({status,json:{error:'injected '+status}})
        return route.continue()
      })
    }
    const revoked=async()=>{
      // The iframe may be removed by the outer identity recheck. Otherwise
      // require the mounted renderer to revoke both identities and all actions.
      await expect.poll(async()=>{
        if(await dialog.count()===0)return 'closed'
        try {
          const [oldCount,newCount,roomCount,reloadCount,retryCount]=await Promise.all([
            original.count(),frame.getByText(titleB,{exact:true}).count(),room.count(),
            frame.getByRole('button',{name:/إعادة تحميل الصفحة/}).count(),
            frame.getByRole('button',{name:/إعادة المحاولة/}).count(),
          ])
          return oldCount===0&&newCount===0&&roomCount===0&&reloadCount===1&&retryCount===0?'revoked':'pending'
        }catch{return 'pending'}
      },{timeout:30_000}).toMatch(/^(closed|revoked)$/)
      await expect(page.getByText(titleA,{exact:true})).toHaveCount(0)
      await expect(page.getByText(titleB,{exact:true})).toHaveCount(0)
      expect(new URL(page.url()).pathname).toBe('/campus')
    }
    await open()
    console.log('THESIS_ACCEPTANCE 1/5: official scheduled record inside campus iframe')
    await fault(503)
    await expect(frame.getByText(/آخر قراءة رسمية/)).toBeVisible({timeout:30_000})
    await expect(original).toBeVisible()
    await expect(room).toBeDisabled()
    await expect(frame.locator('fieldset[inert]')).toHaveCount(1)
    await page.unroute('**/api/thesis?*')
    await frame.getByRole('button',{name:/إعادة المحاولة/}).first().click()
    await expect(frame.getByText(/آخر قراءة رسمية/)).toHaveCount(0)
    await expect(room).toBeEnabled()
    console.log('THESIS_ACCEPTANCE 2/5: injected transient failure kept the official record read-only until recovery')
    for(const [index,status] of [401,403].entries()) {
      const observed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/thesis'&&new URL(r.url()).searchParams.get('admissionId')===a.admission.id&&r.status()===status,{timeout:40_000})
      await fault(status)
      expect((await observed).status()).toBe(status)
      await revoked()
      await page.unroute('**/api/thesis?*')
      console.log('THESIS_ACCEPTANCE '+(index+3)+'/5: injected '+status+' cleared private record and actions')
      await open()
    }
    const actual=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/thesis'&&new URL(r.url()).searchParams.get('admissionId')===a.admission.id&&r.request().method()==='GET'&&r.status()===404,{timeout:40_000})
    await studentB.login(page)
    const rejection=await actual
    expect((await rejection.json()).error).toContain('طلب الالتحاق لا يخص تسجيلك الدراسي')
    await revoked()
    const after=await db.thesisSubmission.findMany({orderBy:{id:'asc'},select:{id:true,userId:true,admissionId:true,title:true,status:true,defenseDate:true,fileVersion:true}})
    expect(after).toEqual(snapshot)
    expect(await db.defenseSession.count({where:{thesisId:{in:[a.thesis.id,b.thesis.id]}}})).toBe(2)
    console.log('THESIS_ACCEPTANCE 5/5: actual second-account request rejected; prior and new private record absent, data unchanged')
  }finally{await Promise.all(contexts.map(c=>c.close()))}
})
