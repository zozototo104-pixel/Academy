// Actual in-campus administration on a disposable built Next/PostgreSQL app.
// No provider, mail credentials, real accounts or production connection.
import { test, expect, type Page, type Locator } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'

const origin = 'https://127.0.0.1:3198'
const database = 'postgresql://campus_extension_local@127.0.0.1:55550/campus_extension_fixture'
const enabled = process.env.CAMPUS_ADMIN_EXTENSION_LOCAL === '1'
test.skip(!enabled, 'requires dedicated disposable admin extension runner')
const db = new PrismaClient({ datasources: { db: { url: database } } })
test.use({ ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, serviceWorkers: 'block' })
test.beforeAll(async () => {
  expect([process.env.E2E_BASE_URL, process.env.NEXT_PUBLIC_APP_URL, process.env.DATABASE_URL, process.env.DIRECT_URL]).toEqual([origin, origin, database, database])
  expect(process.env.AI_AUTO_MODE_ENABLED).toBe('false')
  for (const key of ['SMTP_HOST','AACT_S3_ENDPOINT','AACT_S3_ACCESS_KEY_ID','STRIPE_SECRET_KEY','PAYPAL_CLIENT_SECRET','OPENAI_API_KEY','GEMINI_API_KEY','VERCEL_AUTOMATION_BYPASS_SECRET']) expect(process.env[key]).toBeFalsy()
  const [identity] = await db.$queryRaw<{ name: string; username: string }[]>`SELECT current_database() AS name, current_user AS username`
  expect(identity).toEqual({ name: 'campus_extension_fixture', username: 'campus_extension_local' })
  expect(await db.user.count()).toBe(0)
})
test.afterAll(async () => { if (enabled) await db.$disconnect() })

async function actor(role: 'ADMIN'|'STUDENT', name: string) {
  const token = randomUUID()
  const user = await db.user.create({ data: {
    name, role, status:'ACTIVE', email: randomUUID()+'@example.invalid', password:randomUUID(),
    emailVerifiedAt:new Date(), sessions:{create:{token:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+3600000)}},
  } })
  return {user, login: (page:Page)=>page.context().addCookies([{url:origin,name:'aact_session',value:token,httpOnly:true,secure:true,sameSite:'Lax'}])}
}
const endpoint='/api/admin/extension-requests'
const day=86_400_000

test('administrator confirms and reconciles study extension through official campus service', async ({browser}) => {
  test.setTimeout(180_000)
  const a=await actor('ADMIN','إدارة اختبار أ')
  const b=await actor('ADMIN','إدارة اختبار ب')
  const student=await actor('STUDENT','طالب اختبار محلي')
  const other=await actor('STUDENT','طالب مستقل محلي')
  const unique=()=>randomUUID()
  async function request(owner:typeof student, title:string) {
    const program=await db.program.create({data:{titleAr:title,slug:unique(),description:'Synthetic extension',category:'DIPLOMA',semestersCount:2,maxStudyDays:90,academicApproved:true,academicReadinessStatus:'APPROVED'}})
    const enrollment=await db.enrollment.create({data:{userId:owner.user.id,programId:program.id,status:'ACTIVE',createdAt:new Date(Date.now()-30*day),academicStartedAt:new Date(Date.now()-30*day),finalScore:71}})
    const row=await db.programExtensionRequest.create({data:{userId:owner.user.id,programId:program.id,enrollmentId:enrollment.id,semester:null,requestedDays:9,reason:'اختبار تجديد محلي'}})
    return {row,program,enrollment}
  }
  const target=await request(student,'برنامج اختبار القرار المباشر')
  const lost=await request(student,'برنامج اختبار فقد الرد')
  const conflicting=await request(student,'برنامج اختبار قرار مسؤول آخر')
  const sibling=await request(other,'برنامج مستقل لا يتغير')
  const contexts=await Promise.all([browser.newContext({ignoreHTTPSErrors:true,baseURL:origin,viewport:{width:1366,height:900}}),browser.newContext({ignoreHTTPSErrors:true,baseURL:origin})])
  const [ctx,ctxB]=contexts
  const page=await ctx.newPage(), pageB=await ctxB.newPage()
  const posts:string[]=[]
  try {
    for (const c of contexts) await c.route('**/*',route=>{
      const u=new URL(route.request().url())
      return u.origin===origin||u.protocol==='blob:' ? route.continue() : route.abort()
    })
    await a.login(page); await b.login(pageB)
    expect((await (await page.request.get('/api/auth/me')).json()).user.id).toBe(a.user.id)
    expect((await (await pageB.request.get('/api/auth/me')).json()).user.id).toBe(b.user.id)
    const open=async()=>{
      await page.goto('/campus#directory',{waitUntil:'domcontentloaded'})
      await page.getByRole('button',{name:/^مسؤولة الاستقبال/}).first().click()
      await page.getByRole('tab',{name:'خيارات الموظف'}).click()
      await page.getByRole('button',{name:'إدارة المقر',exact:true}).click()
      const dialog=page.locator('dialog[data-campus-window="service"]')
      await expect(dialog).toHaveCount(1)
      await expect(dialog.locator('iframe')).toHaveAttribute('src',/\/campus\/counter\/admin/)
      expect(new URL(page.url()).pathname).toBe('/campus')
      const frame=dialog.frameLocator('iframe')
      await frame.getByRole('button',{name:/طلبات المراجعة/}).click()
      await expect(frame.getByText(/طلبات تمديد البرامج/)).toBeVisible()
      return frame
    }
    let frame=await open()
    const card=(item:typeof target)=>frame.locator('div.rounded-xl.border.bg-white').filter({hasText:item.program.titleAr})
    const state=async(item:typeof target)=>db.programExtensionRequest.findUniqueOrThrow({where:{id:item.row.id}})
    const audit=async(item:typeof target)=>db.auditLog.findMany({where:{entity:'ProgramExtensionRequest',entityId:item.row.id,action:{in:['EXTENSION_REQUEST_APPROVED','EXTENSION_REQUEST_REJECTED']}}})
    const decide=async(item:typeof target,action:'اعتماد'|'رفض',accept:boolean,days=9)=>{
      const row=card(item)
      await expect(row).toHaveCount(1)
      await row.getByPlaceholder('أيام ممنوحة').fill(String(days))
      const prompt=page.waitForEvent('dialog')
      const clicking=row.getByRole('button',{name:action,exact:true}).click()
      const confirm=await prompt
      expect(confirm.message()).toContain(student.user.name)
      expect(confirm.message()).toContain(item.program.titleAr)
      expect(confirm.message()).toContain('البرنامج كاملًا')
      if (accept) await confirm.accept(); else await confirm.dismiss()
      await clicking
    }
    page.on('request',r=>{if(new URL(r.url()).pathname===endpoint&&r.method()==='POST')posts.push(r.postDataJSON().requestId)})
    // Both cancelled decisions leave the actual pending record and table intact.
    await decide(target,'اعتماد',false,12)
    await decide(target,'رفض',false)
    expect(posts).toEqual([])
    expect((await state(target)).status).toBe('PENDING')
    await frame.getByRole('button',{name:'تحديث الالتماسات'}).click()
    await expect(card(target)).toBeVisible()
    expect(await audit(target)).toHaveLength(0)

    // Approved response: exactly one real decision, date and official row.
    const direct=page.waitForResponse(r=>new URL(r.url()).pathname===endpoint&&r.request().method()==='POST')
    await decide(target,'اعتماد',true,12)
    expect((await direct).status()).toBe(200)
    const approved=await state(target)
    expect(approved).toMatchObject({status:'APPROVED',grantedDays:12,decidedById:a.user.id})
    expect(approved.validUntil).not.toBeNull()
    await expect(frame.getByText(/اعتُمد التمديد لمدة 12 يومًا/)).toContainText(approved.validUntil!.toISOString())
    await expect(card(target)).toHaveCount(0)
    expect(await audit(target)).toHaveLength(1)

    // Lost acknowledgement after actual server commit, plus failed queue refresh:
    // preserve verified history without any retry of the decision.
    let committed=false
    await page.route('**/api/admin/extension-requests*',async route=>{
      const u=new URL(route.request().url())
      if(route.request().method()==='POST'&&route.request().postDataJSON().requestId===lost.row.id){
        const res=await route.fetch()
        expect(res.status()).toBe(200)
        committed=true
        return route.abort()
      }
      if(committed&&u.searchParams.get('status')==='PENDING')return route.fulfill({status:503,json:{error:'synthetic queue outage'}})
      return route.continue()
    })
    await decide(lost,'اعتماد',true,9)
    await expect(frame.getByText(/السجل يطابق محاولتك/)).toBeVisible()
    const lostSaved=await state(lost)
    await expect(frame.getByText(/السجل يطابق محاولتك/)).toContainText(lostSaved.validUntil!.toISOString())
    await expect(frame.getByText(/تعذر تحميل الالتماسات/)).toBeVisible()
    expect(lostSaved).toMatchObject({status:'APPROVED',grantedDays:9,decidedById:a.user.id})
    expect(await audit(lost)).toHaveLength(1)
    await page.unroute('**/api/admin/extension-requests*')
    await frame.getByRole('button',{name:'تحديث الالتماسات'}).click()
    await expect(card(conflicting)).toBeVisible()

    // A different authorised administrator wins the race. Their official
    // rejection is displayed as conflicting with the attempted approval.
    await page.route('**/api/admin/extension-requests*',async route=>{
      if(route.request().method()==='POST'&&route.request().postDataJSON().requestId===conflicting.row.id){
        const won=await pageB.request.post(endpoint,{data:{requestId:conflicting.row.id,action:'REJECT',adminNote:'اختبار قرار آخر'}})
        expect(won.status()).toBe(200)
      }
      return route.continue()
    })
    await decide(conflicting,'اعتماد',true,9)
    await expect(frame.getByText(/تعارض مع المحاولة/)).toContainText('الرفض مسجّل في السجل الرسمي')
    await expect(frame.getByText(/تعارض مع المحاولة/)).toContainText('مسؤول آخر')
    expect((await state(conflicting))).toMatchObject({status:'REJECTED',decidedById:b.user.id,grantedDays:null,validUntil:null})
    expect(await audit(conflicting)).toHaveLength(1)
    expect(posts).toEqual([target.row.id,lost.row.id,conflicting.row.id])
    await page.unroute('**/api/admin/extension-requests*')

    // The student session cannot read the admin queue; old private window
    // must no longer expose the sibling record after a session recheck.
    await expect(card(sibling)).toBeVisible()
    await other.login(page)
    const denied=await page.request.get(endpoint+'?status=PENDING')
    expect(denied.status()).toBe(403)
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await expect(frame.getByText(sibling.program.titleAr,{exact:false})).toHaveCount(0)
    expect((await state(sibling)).status).toBe('PENDING')
    expect(await audit(sibling)).toHaveLength(0)
    for(const x of [target,lost,conflicting,sibling])expect((await db.enrollment.findUniqueOrThrow({where:{id:x.enrollment.id}})).finalScore).toBe(71)
    expect(await db.emailLog.count({where:{status:'SENT'}})).toBe(0)
    console.log('ADMIN_EXTENSION_DISPOSABLE: cancel, one approved write, lost acknowledgement, conflicting decision, identity isolation and grades preserved')
  } finally { await Promise.all(contexts.map(c=>c.close())) }
})
