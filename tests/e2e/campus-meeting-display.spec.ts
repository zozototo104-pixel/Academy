import {test,expect,type Page} from '@playwright/test'

// Synthetic invite, SDK substitute and media controls. No remote Zoom or attendance.
async function invitation(page:Page,baseURL:string,light=false) {
  const origin=new URL(baseURL).origin
  if(!['localhost','127.0.0.1'].includes(new URL(origin).hostname))throw Error('Loopback only')
  let joins=0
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
      window.ZoomMtgEmbedded={createClient(){
        let root
        return {async init(options){root=options.zoomAppRoot},
          async join(){
            const b=document.createElement('button')
            b.style.cssText='width:100%;height:100%;min-height:96px;background:#0f3246;color:white;font-size:20px'
            b.textContent='عرض تجريبي · رفع اليد'
            b.onclick=()=>b.textContent='عرض تجريبي · تم رفع اليد'
            root.appendChild(b)
          },async leaveMeeting(){window.mockLeaves++}}
      }}`:'void 0'})
    if(url.origin!==origin)return route.abort()
    if(url.pathname==='/api/meetings/mock-screen'){
      if(request.method()==='POST'){
        joins++
        return route.fulfill({json:{meetingUrl:'https://example.invalid/zoom',zoomSdk:{meetingNumber:'test'}}})
      }
      return route.fulfill({json:{level:'FULL',joinOpen:true,effectiveStatus:'ACTIVE',
        meeting:{title:'لقاء تجريبي',provider:'ZOOM',startsAt:new Date().toISOString(),
          endsAt:new Date(Date.now()+3600000).toISOString(),timezone:'Asia/Gaza'}}})
    }
    if(url.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true}})
    return route.continue()
  })
  await page.goto(origin+'/campus/meeting/mock-screen',{timeout:90000})
  await page.getByRole('button',{name:'الذهاب إلى قاعة المقر'}).click()
  return ()=>joins
}
test.describe('Campus meeting surface',()=>{
  test.skip(({baseURL})=>!baseURL||!['127.0.0.1','localhost'].includes(new URL(baseURL).hostname),'local synthetic viewer only')
  test.setTimeout(200000)
  test('walk, seat, interact, resize, return and rejoin without replacing the room',async({page,baseURL},info)=>{
    await page.setViewportSize({width:1360,height:940})
    const joins=await invitation(page,baseURL!)
    const room=page.getByRole('region',{name:'قاعة اجتماعات المقر'})
    const canvas=room.locator('canvas')
    await expect(room.getByText('الممر إلى قاعة الاجتماعات')).toBeVisible({timeout:90000})
    await page.screenshot({path:info.outputPath('corridor.png')})
    await expect(canvas).toHaveAttribute('data-floor','2',{timeout:30000})
    await expect(room.getByText('وصلت إلى طاولة الاجتماع')).toBeVisible({timeout:30000})
    await expect(canvas).toHaveAttribute('data-activity-building','rendered')
    await canvas.evaluate(c=>c.setAttribute('data-fixture','same'))
    await room.screenshot({path:info.outputPath('seated.png')})
    expect(joins()).toBe(0)
    if(await room.getByRole('group',{name:'اختيار مقعد المشاهدة'}).count()){
      const seat=room.getByRole('button',{name:'مقعد 2'})
      await seat.click()
      await expect(seat).toHaveAttribute('aria-pressed','true')
      await expect(room.getByLabel('شاشة قاعة الاجتماع')).toHaveAttribute('data-projection',/.+/)
    }
    const join=page.getByRole('button',{name:'دخول غرفة الاجتماع الآن'})
    await join.click()
    const viewer=room.getByText('عرض تجريبي · رفع اليد')
    await viewer.click({timeout:30000})
    await expect(room.getByText('عرض تجريبي · تم رفع اليد')).toBeVisible()
    await room.screenshot({path:info.outputPath('display.png')})
    await page.setViewportSize({width:990,height:800})
    await room.getByText('تكبير شاشة الاجتماع').click()
    await room.getByText('العودة إلى مقعدي').click()
    await expect(room.getByText('عرض تجريبي · تم رفع اليد')).toBeVisible()
    expect(joins()).toBe(1)
    await page.getByRole('button',{name:'مغادرة الفيديو والبقاء في القاعة'}).click()
    await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'mockLeaves'))).toBe(1)
    await join.click()
    await expect(viewer).toBeVisible()
    await expect(canvas).toHaveAttribute('data-fixture','same')
    expect(joins()).toBe(2)
    expect(await page.evaluate(()=>Reflect.get(window,'mediaRequests'))).toBe(0)
  })
  for(const mobile of ['', 'iPad', 'iPhone'])test('no WebGL, '+(mobile?mobile+' external choice':'interactive light display'),async({page,baseURL},info)=>{
    if(mobile)await page.addInitScript(device=>{
      Object.defineProperty(navigator,'userAgent',{value:device==='iPad'?'Macintosh Safari':'iPhone Mobile'})
      Object.defineProperty(navigator,'platform',{value:device==='iPad'?'MacIntel':'iPhone'})
      Object.defineProperty(navigator,'maxTouchPoints',{value:5})
    },mobile)
    await page.setViewportSize({width:390,height:844})
    const joins=await invitation(page,baseURL!,true)
    await expect(page.getByText(/تعذّر عرض القاعة/)).toBeVisible({timeout:45000})
    await page.getByRole('button',{name:'دخول غرفة الاجتماع الآن'}).click()
    if(mobile){
      await expect(page.getByRole('link',{name:'فتح الاجتماع في نافذة خارجية'})).toHaveAttribute('href','https://example.invalid/zoom')
      await expect(page.getByText(/عرض تجريبي/)).toHaveCount(0)
    }else await page.getByText('عرض تجريبي · رفع اليد').click()
    expect(joins()).toBe(1)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    await page.screenshot({path:info.outputPath(mobile?mobile+'.png':'light.png')})
  })
})
