import { writeFileSync } from 'node:fs'
import { test, expect, type Locator, type Page } from '@playwright/test'

// Synthetic invite, SDK substitute and media controls. No remote Zoom or attendance.
async function capture(page: Page, target: Page | Locator, path: string) {
  try {
    await target.screenshot({ path, animations: 'disabled', timeout: 15_000 })
  } catch (err) {
    if (page.context().browser()?.browserType().name() !== 'chromium') throw err
    const cdp = await page.context().newCDPSession(page)
    try {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path, Buffer.from(res.data, 'base64'))
    } finally {
      await cdp.detach().catch(() => {})
    }
  }
}
type FixtureHandle = {
  joins: () => number
  officeActions: () => string[]
  setEnded: (ended: boolean) => void
}
async function invitation(page:Page,baseURL:string,light=false): Promise<FixtureHandle> {
  const origin=new URL(baseURL).origin
  if(!['localhost','127.0.0.1'].includes(new URL(origin).hostname))throw Error('Loopback only')
  let joins=0
  let ended=false
  const officeActions:string[]=[]
  await page.addInitScript(({light})=>{
    if(light) {
      Object.defineProperty(window,'WebGL2RenderingContext',{value:undefined})
      const get=HTMLCanvasElement.prototype.getContext
      Object.defineProperty(HTMLCanvasElement.prototype,'getContext',{value:function(type:string,...args:unknown[]){
        return type.startsWith('webgl')?null:Reflect.apply(get,this,[type,...args])
      }})
    }
    Object.assign(window,{mockLeaves:0,mediaRequests:0})
    if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{
      Reflect.set(window,'mediaRequests',Number(Reflect.get(window,'mediaRequests'))+1)
      throw Error('no devices in fixture')
    }
  },{light})
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.hostname==='source.zoom.us')return route.fulfill({contentType:'application/javascript',body:
      url.pathname.includes('zoom-meeting-embedded')?`
      window.ZoomMtgEmbedded={destroyClient(){},createClient(){
        let root
        return {async init(options){root=options.zoomAppRoot},
          async join(){
            const b=document.createElement('button')
            b.style.cssText='width:100%;height:100%;min-height:96px;background:#0f3246;color:white;font-size:20px'
            b.textContent='عرض تجريبي · رفع اليد'
            b.onclick=()=>b.textContent='عرض تجريبي · تم رفع اليد'
            root.appendChild(b)
          },on(){},getCurrentUser(){return {audio:'computer',muted:true}},async leaveMeeting(){window.mockLeaves++}}
      }}`:'void 0'})
    if(url.origin!==origin)return route.abort()
    if(url.pathname==='/api/campus/office' && request.method()==='POST'){
      try{
        const body=request.postDataJSON() as {action?:string}
        if(body?.action)officeActions.push(body.action)
      }catch{/* ignore malformed test payload */}
      return route.fulfill({json:{ok:true}})
    }
    if(url.pathname==='/api/meetings/mock-screen'){
      if(request.method()==='POST'){
        joins++
        return route.fulfill({json:{meetingUrl:'https://example.invalid/zoom',zoomSdk:{meetingNumber:'test'}}})
      }
      return route.fulfill({json:{level:'FULL',viewerUserId:'mock-viewer',claimedInviteId:'mock-invite',joinOpen:!ended,effectiveStatus:ended?'ENDED':'ACTIVE',
        meeting:{title:'لقاء تجريبي',provider:'ZOOM',startsAt:new Date().toISOString(),
          endsAt:new Date(Date.now()+3600000).toISOString(),timezone:'Asia/Gaza'}}})
    }
    if(url.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}})
    return route.continue()
  })
  await page.goto(origin+'/campus/meeting/mock-screen',{timeout:90000})
  await page.getByRole('button',{name:'الذهاب إلى قاعة المقر'}).click()
  return {joins:()=>joins,officeActions:()=>[...officeActions],setEnded:v=>{ended=v}}
}
test.describe('Campus meeting surface',()=>{
  test.skip(({baseURL})=>!baseURL||!['127.0.0.1','localhost'].includes(new URL(baseURL).hostname),'local synthetic viewer only')
  test.setTimeout(200000)
  test('walk, seat, interact, resize, return and rejoin without replacing the room',async({page,baseURL},info)=>{
    await page.setViewportSize({width:1360,height:940})
    const fixture=await invitation(page,baseURL!)
    const joins=fixture.joins
    const room=page.getByRole('region',{name:'قاعة اجتماعات المقر'})
    const canvas=room.locator('canvas')
    const surface=room.getByLabel('شاشة قاعة الاجتماع')
    await expect(room.getByText('الممر إلى قاعة الاجتماعات')).toBeVisible({timeout:90000})
    await capture(page,page,info.outputPath('corridor.png'))
    await expect(canvas).toHaveAttribute('data-floor','2',{timeout:30000})
    await expect(room.getByText('وصلت إلى طاولة الاجتماع')).toBeVisible({timeout:30000})
    await expect(canvas).toHaveAttribute('data-activity-building','rendered')
    await canvas.evaluate(c=>c.setAttribute('data-fixture','same'))
    const seatGroup=room.getByRole('group',{name:'اختيار مقعد المشاهدة'})
    await expect(seatGroup).toBeVisible()
    const seat1=room.getByRole('button',{name:'مقعد 1'})
    const seat2=room.getByRole('button',{name:'مقعد 2'})
    const seat3=room.getByRole('button',{name:'مقعد 3'})
    await expect(seat1).toHaveAttribute('aria-pressed','true')
    await expect(canvas).toHaveAttribute('data-meeting-seat','0')
    await expect(surface).toHaveAttribute('data-projection',/.+/)
    const proj1=await surface.getAttribute('data-projection')
    await capture(page,room,info.outputPath('seated.png'))
    await seat2.click()
    await expect(seat2).toHaveAttribute('aria-pressed','true')
    await expect(canvas).toHaveAttribute('data-meeting-seat','1')
    await expect.poll(()=>surface.getAttribute('data-projection')).not.toBe(proj1)
    const proj2=await surface.getAttribute('data-projection')
    await capture(page,room,info.outputPath('seated-seat2.png'))
    await seat3.click()
    await expect(seat3).toHaveAttribute('aria-pressed','true')
    await expect(canvas).toHaveAttribute('data-meeting-seat','2')
    await expect.poll(()=>surface.getAttribute('data-projection')).not.toBe(proj2)
    await seat1.click()
    await expect(canvas).toHaveAttribute('data-meeting-seat','0')
    expect(joins()).toBe(0)
    const join=page.getByRole('button',{name:'دخول غرفة الاجتماع الآن'})
    await join.click()
    const viewer=room.getByText('عرض تجريبي · رفع اليد')
    await viewer.click({timeout:30000})
    await expect(room.getByText('عرض تجريبي · تم رفع اليد')).toBeVisible()
    await capture(page,room,info.outputPath('display.png'))
    await page.setViewportSize({width:990,height:800})
    await room.getByText('تكبير شاشة الاجتماع').click()
    await capture(page,room,info.outputPath('expanded.png'))
    await room.getByText('العودة إلى مقعدي').click()
    await seat2.click()
    await expect(canvas).toHaveAttribute('data-meeting-seat','1')
    await seat1.click()
    await expect(room.getByText('عرض تجريبي · تم رفع اليد')).toBeVisible()
    expect(joins()).toBe(1)
    expect(await page.evaluate(()=>Reflect.get(window,'mockLeaves'))).toBe(0)
    await page.getByRole('button',{name:'مغادرة الفيديو والبقاء في القاعة'}).click()
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'mockLeaves'))).toBe(1)
    await join.click()
    await expect(viewer).toBeVisible()
    await expect(canvas).toHaveAttribute('data-fixture','same')
    expect(joins()).toBe(2)
    expect(await page.evaluate(()=>Reflect.get(window,'mediaRequests'))).toBe(0)
  })
  test('ended invite closes Zoom once and stops presence heartbeat',async({page,baseURL},info)=>{
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.setViewportSize({width:1360,height:940})
    const fixture=await invitation(page,baseURL!)
    const room=page.getByRole('region',{name:'قاعة اجتماعات المقر'})
    await expect(room.getByText('وصلت إلى طاولة الاجتماع')).toBeVisible({timeout:90000})
    await page.getByRole('button',{name:'دخول غرفة الاجتماع الآن'}).click()
    await expect(room.getByText('عرض تجريبي · رفع اليد')).toBeVisible({timeout:30000})
    await expect.poll(()=>fixture.officeActions().includes('meeting'),{timeout:15000}).toBe(true)
    fixture.setEnded(true)
    await expect(page.getByText('انتهى هذا الاجتماع وأُغلق الدخول إليه.')).toBeVisible({timeout:35000})
    await expect(page.getByText(/عرض تجريبي/)).toHaveCount(0)
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'mockLeaves'))).toBe(1)
    await page.waitForTimeout(1000)
    expect(await page.evaluate(()=>Reflect.get(window,'mockLeaves'))).toBe(1)
    const actions=fixture.officeActions()
    const leaveIdx=actions.lastIndexOf('leave')
    expect(leaveIdx).toBeGreaterThan(-1)
    expect(actions.slice(leaveIdx+1).includes('meeting')).toBe(false)
    await capture(page,page,info.outputPath('ended-cleanup.png'))
  })
  for(const mobile of ['', 'iPad', 'iPhone'])test('no WebGL, '+(mobile?mobile+' external choice':'interactive light display'),async({page,baseURL},info)=>{
    if(mobile)await page.addInitScript(device=>{
      Object.defineProperty(navigator,'userAgent',{value:device==='iPad'?'Macintosh Safari':'iPhone Mobile'})
      Object.defineProperty(navigator,'platform',{value:device==='iPad'?'MacIntel':'iPhone'})
      Object.defineProperty(navigator,'maxTouchPoints',{value:5})
    },mobile)
    await page.setViewportSize({width:390,height:844})
    const {joins}=await invitation(page,baseURL!,true)
    await expect(page.getByText(/تعذّر عرض القاعة/)).toBeVisible({timeout:45000})
    await page.getByRole('button',{name:'دخول غرفة الاجتماع الآن'}).click()
    if(mobile){
      await expect(page).toHaveURL(/\/meetings\/claimed\/mock-invite\/room\?presentation=campus$/)
      await expect(page.getByRole('button',{name:'دخول الاجتماع الآن'})).toBeVisible()
      await expect(page.getByText(/لا تحتاج إلى حساب أو تطبيق Zoom/)).toBeVisible()
      await expect(page.getByText(/الكاميرا والميكروفون اختياريان/)).toBeVisible()
      await expect(page.getByRole('link',{name:'فتح الاجتماع في نافذة خارجية'})).toHaveCount(0)
      await expect(page.getByText(/عرض تجريبي/)).toHaveCount(0)
      expect(joins()).toBe(0)
    }else{
      await page.getByText('عرض تجريبي · رفع اليد').click()
      expect(joins()).toBe(1)
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    await capture(page,page,info.outputPath(mobile?mobile+'.png':'light.png'))
  })
})
