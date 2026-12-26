import {test, expect, type Page, type Locator} from '@playwright/test'
import {PrismaClient} from '@prisma/client'
import {createHash, randomUUID} from 'node:crypto'

const origin = 'http://127.0.0.1:3213'
const db = new PrismaClient()
test.beforeAll(async () => {
  const fixture = 'postgresql://rooms@127.0.0.1:55493/rooms_fixture'
  if (process.env.CAMPUS_WINDOWS_LOCAL_QA !== '1' || process.env.DATABASE_URL !== fixture || process.env.DIRECT_URL !== fixture || process.env.NEXT_PUBLIC_APP_URL !== origin || process.env.SMTP_HOST || process.env.AACT_S3_ENDPOINT) {
    throw new Error('Campus window journeys require the disposable loopback database and no external services')
  }
  const [identity] = await db.$queryRaw<{database: string}[]>`SELECT current_database() AS database`
  expect(identity.database).toBe('rooms_fixture')
  expect(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}})).toBe(0)
})
test.afterAll(async () => { await db.$disconnect() })

async function student(page: Page) {
  const url = 'postgresql://rooms@127.0.0.1:55493/rooms_fixture'
  expect(process.env.DATABASE_URL).toBe(url)
  expect(process.env.DIRECT_URL).toBe(url)
  expect(process.env.NEXT_PUBLIC_APP_URL).toBe(origin)
  expect(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}})).toBe(0)
  const token = randomUUID()
  const user = await db.user.create({data:{
    name:'طالب محلي', role:'STUDENT', email:randomUUID()+'@example.invalid', password:randomUUID(),
    emailVerifiedAt:new Date(), sessions:{create:{token:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+3600000)}},
  }})
  const program = await db.program.create({data:{
    slug:randomUUID(), titleAr:'برنامج محلي', category:'DIPLOMA', description:'محلي', semestersCount:1,
    academicApproved:true, academicReadinessStatus:'APPROVED',
  }})
  await db.enrollment.create({data:{userId:user.id,programId:program.id,status:'ACTIVE',studyMode:'AI_SELF_STUDY',academicStartedAt:new Date(Date.now()-60000)}})
  await page.context().addCookies([{url:origin,name:'aact_session',value:token,httpOnly:true}])
}

test.beforeEach(async ({page}) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.startsWith('/api/')) {
      const allowed = /^\/api\/(auth\/me|campus\/(context|presence|office|hub|today|study|study\/plan|library)|public\/academic-research|monitoring\/web-vitals)$/
      if (!allowed.test(url.pathname)) return route.abort()
    }
    return route.continue()
  })
  await page.addInitScript(() => {
    // Exercise the lightweight directory and room roster, independent of the GPU.
    Object.defineProperty(window,'WebGL2RenderingContext',{value:undefined})
    for (const event of ['pointerdown','pointerup','click','focusin']) {
      document.addEventListener(event, e => {
        const target = e.target as HTMLElement
        console.debug('campus-event', event, e.isTrusted, target.tagName, target.closest('button')?.textContent?.slice(0,45))
      },true)
    }
  })
})

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  return {wait, release}
}

const press = (target: Locator) => test.info().project.use.hasTouch ? target.tap() : target.click()
const library = (page: Page) => page.getByRole('button',{name:/^المكتبة العامة ·/})
const directory = (page: Page) => page.goto('/campus#directory',{waitUntil:'domcontentloaded'})
const study = (page: Page) => page.getByRole('button',{name:/^قاعة المذاكرة ·/})
const room = (page: Page) => page.locator('dialog[data-campus-window="room"]')
const frames = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

test('directory keeps the pressed target while the real daily snapshot arrives', async ({page}, info) => {
  await student(page)
  const held = gate()
  await page.route(origin+'/api/campus/today',async route => {
    const response = await route.fetch()
    await held.wait
    await route.fulfill({response})
  },{times:1})
  await directory(page)
  const target = study(page)
  await expect(target).toBeVisible()
  const status = page.getByText('جارٍ التحقق…',{exact:true})
  await expect(status).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  await frames(page)
  const box = (await target.boundingBox())!
  const x = box.x + box.width/2, y = box.y + box.height/2
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.screenshot({path:info.outputPath('pressed.png')})
  const done = page.waitForResponse(origin+'/api/campus/today')
  held.release()
  expect((await done).status()).toBe(200)
  await expect(status).toHaveCount(0)
  await frames(page)
  const after = await target.boundingBox()
  console.log('geometry',info.project.name,box,after)
  await page.screenshot({path:info.outputPath('settled.png')})
  await page.mouse.up()
  expect.soft(after).toEqual(box)
  await expect(room(page)).toBeVisible()
  await expect(room(page)).toHaveAccessibleName('قاعة المذاكرة')
  await expect(room(page)).toHaveCSS('direction','rtl')
  await page.screenshot({path:info.outputPath('opened.png')})
})

test('a public control stays reachable as the signed-in directory resolves',async ({page},info) => {
  await student(page)
  const held = gate()
  await page.route(origin+'/api/campus/context',async route => {
    const response = await route.fetch()
    await held.wait
    await route.fulfill({response})
  },{times:1})
  await directory(page)
  const target = library(page)
  await target.scrollIntoViewIfNeeded()
  await frames(page)
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2)
  await page.mouse.down()
  held.release()
  await expect(study(page)).toBeVisible()
  await frames(page)
  const after = await target.boundingBox()
  await page.screenshot({path:info.outputPath('public-ready.png')})
  console.log('public geometry', info.project.name, box, after)
  await page.mouse.up()
  expect.soft(after).toEqual(box)
  await expect(room(page)).toHaveAccessibleName('المكتبة العامة')
  await expect(room(page)).toBeVisible()
})

test('study closes while loading and restores keyboard access after verification',async ({page},info) => {
  await student(page)
  const held = gate()
  await page.route(origin+'/api/campus/study',async route => {
    await held.wait
    await route.abort()
  },{times:1})
  const ready = page.waitForResponse(origin+'/api/campus/today')
  await directory(page)
  expect((await ready).status()).toBe(200)
  await expect(page.getByText('جارٍ التحقق…',{exact:true})).toHaveCount(0)
  const target = study(page)
  await press(target)
  const modal = room(page)
  await expect(modal).toBeVisible()
  await expect(modal.getByText('جارٍ تحديث المقاعد…')).toBeVisible()
  const auth = gate()
  await page.route(origin+'/api/campus/context', async route => {
    await auth.wait
    await route.continue()
  },{times:1})
  await press(modal.getByRole('button',{name:/العودة للمقر/}))
  held.release()
  await expect(page.getByText('جارٍ التحقق من الحساب…')).toBeVisible()
  await frames(page)
  await expect(modal).toHaveCount(0)
  const renewed = page.waitForResponse(origin+'/api/campus/today')
  auth.release()
  await expect(target).toBeVisible()
  expect((await renewed).status()).toBe(200)
  await frames(page)
  console.log('return focus', info.project.name, await page.evaluate(() => document.activeElement?.tagName))
  await expect.soft(page.locator('main :focus')).toHaveCount(1)
  await expect.soft(page.getByRole('heading',{name:'دليل مكاتب الأكاديمية'})).toBeFocused()
  await target.press('Enter')
  await expect(modal.getByText(/الموجودون الآن/)).toBeVisible()
  await expect(modal).toHaveCount(1)
  await page.setViewportSize(info.project.use.hasTouch ? {width:844,height:390} : {width:960,height:580})
  await expect(modal.getByRole('button',{name:/العودة للمقر/})).toBeInViewport()
  await page.screenshot({path:info.outputPath('resized.png')})
  // Synthetic visibility signals; same browser session, real account refresh.
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(modal).toBeHidden()
  await page.evaluate(() => {
    Reflect.deleteProperty(document,'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(modal).toBeVisible()
  await expect(modal.getByText(/الموجودون الآن/)).toBeVisible()
  await frames(page)
  expect.soft(await modal.evaluate(el => el.contains(document.activeElement)), 'room focus after resume').toBe(true)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(target).toBeVisible()
})

test('library can dismiss pending reads, retry HTTP failure and reopen once',async ({page},info) => {
  const endpoint = origin+'/api/public/academic-research?*'
  const held = gate()
  const started = gate()
  await page.route(endpoint,async route => {
    started.release()
    await held.wait
    await route.abort()
  },{times:1})
  const context = page.waitForResponse(origin+'/api/campus/context')
  await directory(page)
  expect((await context).status()).toBe(200)
  const modal = room(page)
  await press(library(page))
  await expect(modal.getByText('جارٍ تحميل الفهرس…')).toBeVisible()
  await started.wait
  await press(modal.getByRole('button',{name:/إغلاق المكتبة/}))
  await expect(modal).toHaveCount(0)
  await page.route(endpoint,route => route.fulfill({status:503,body:'unavailable'}),{times:1})
  await press(library(page))
  held.release()
  await expect(modal).toHaveCount(1)
  await press(modal.getByRole('button',{name:/أعد المحاولة/}))
  await expect(modal.getByText(/لا توجد مواد منشورة مطابقة/)).toBeVisible()
  await page.screenshot({path:info.outputPath('library.png')})
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await frames(page)
  expect.soft(await library(page).evaluate(el => el === document.activeElement),'library trigger focus after Escape').toBe(true)
  await library(page).press('Enter')
  await expect(modal).toHaveCount(1)
  await expect(modal.getByText(/لا توجد مواد منشورة مطابقة/)).toBeVisible()
})

test('public door owns focus and survives nested service return',async ({page},info) => {
  const context = page.waitForResponse(origin+'/api/campus/context')
  await directory(page)
  expect((await context).status()).toBe(200)
  const trigger = page.getByRole('button',{name:'خريطة المقر والقاعات',exact:true})
  await press(trigger)
  const map = page.getByRole('dialog',{name:'خريطة المقر',exact:true})
  await press(map.getByRole('button',{name:/الثاني · الأنشطة/}))
  await press(map.getByRole('button',{name:/^حدّد على الخريطة · شؤون الخريجين/}))
  await press(map.getByRole('button',{name:'انتقل الآن'}))
  await expect(map).toHaveCount(0)
  const door = page.getByRole('dialog',{name:'دخول القاعة'})
  await expect(door).toBeVisible()
  await expect(door).toHaveCSS('direction','rtl')
  await expect.soft(door.locator(':focus')).toHaveCount(1)
  await page.screenshot({path:info.outputPath('door.png')})
  const action = door.locator('a[href="/verify"]')
  const service = page.locator('dialog[data-campus-window="service"]')
  await press(action)
  await expect(service).toBeVisible()
  await expect(service).toHaveCount(1)
  await expect(service.locator('iframe')).toHaveAttribute('src',/^\/verify\b/)
  await expect(service.frameLocator('iframe').getByRole('heading',{name:'التحقق من الشهادات'})).toBeVisible()
  await page.screenshot({path:info.outputPath('service.png')})
  await press(service.getByRole('button',{name:'إغلاق والعودة للمقر'}))
  await expect(service).toHaveCount(0)
  await expect(door).toBeVisible()
  await frames(page)
  expect.soft(await action.evaluate(el => el === document.activeElement),'service link focus after return').toBe(true)
  await action.press('Enter')
  await expect(service).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(service).toHaveCount(0)
  await expect(door).toBeVisible()
  await frames(page)
  expect.soft(await action.evaluate(el => el === document.activeElement),'service link focus after Escape').toBe(true)
  await page.keyboard.press('Escape')
  await expect(door).toHaveCount(0)
  await press(trigger)
  await expect(map).toBeVisible()
})

test('a failed badge read neither moves a target nor commits an abandoned press', async ({page},info) => {
  await student(page)
  const held = gate()
  await page.route(origin+'/api/campus/today',async route => {
    await held.wait
    await route.fulfill({status:503,body:'unavailable'})
  },{times:1})
  await directory(page)
  const target = library(page)
  await expect(study(page)).toBeVisible()
  await expect(page.getByText('جارٍ التحقق…',{exact:true})).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  const x = box.x+box.width/2, y = box.y+box.height/2
  const touch = info.project.name === 'chromium-phone' ? await page.context().newCDPSession(page) : null
  if (touch) await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]})
  else { await page.mouse.move(x,y); await page.mouse.down() }
  held.release()
  await expect(page.getByRole('alert').filter({hasText:/مهامك/})).toBeVisible()
  await frames(page)
  expect(await target.boundingBox()).toEqual(box)
  if (touch) await touch.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]})
  else { await page.mouse.move(2,2); await page.mouse.up() }
  await frames(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await press(target)
  await expect(room(page)).toHaveAccessibleName('المكتبة العامة')
  await expect(room(page)).toBeVisible()
})
