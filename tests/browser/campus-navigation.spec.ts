import {expect,test,type Locator} from '@playwright/test'

test.beforeEach(async({page,baseURL})=>{
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    return url.origin===baseURL && url.pathname!=='/api/monitoring/csp' ? route.continue() : route.abort()
  })
})

const checkTargets=async(pins:Locator)=>{
  const problems=await pins.evaluateAll(buttons=>{
    const rects=buttons.map(b=>b.getBoundingClientRect())
    const box=buttons[0].parentElement!.getBoundingClientRect()
    return rects.flatMap((r,i)=>{
      const errors:string[]=[]
      if(r.width<44 || r.height<44) errors.push('small '+i)
      if(r.left<box.left-1||r.top<box.top-1||r.right>box.right+1||r.bottom>box.bottom+1) errors.push('clipped '+i)
      for(const [j,s] of rects.entries())
        if(j>i && Math.min(r.right,s.right)>Math.max(r.left,s.left)+.1 && Math.min(r.bottom,s.bottom)>Math.max(r.top,s.top)+.1)
          errors.push('overlap '+i+'-'+j)
      return errors
    })
  })
  expect.soft(problems).toEqual([])
}

test('directory | floor keys, touch targets and explicit navigation',async({page},info)=>{
  const fallback=info.project.name==='phone'
  await page.goto(fallback?'/campus':'/campus#directory',{waitUntil:'domcontentloaded'})
  if(fallback) await expect(page.getByRole('heading',{name:/تعذّر تشغيل العرض/})).toBeVisible({timeout:90000})
  const trigger=page.getByRole('button',{name:'خريطة المقر والقاعات',exact:true})
  await trigger.focus({timeout:90000})
  await trigger.press('Enter')
  const map=page.getByRole('dialog',{name:'خريطة المقر',exact:true})
  await expect(map).toBeVisible()
  await expect(map).toHaveCSS('direction','rtl')
  const floor=(name:string)=>map.getByRole('button',{name,exact:true})
  const pins=map.locator('button[aria-label^="حدّد"]')
  for(const label of ['الأرضي','الأول','الثاني · الأنشطة']){
    await floor(label).click()
    await expect(pins.first()).toBeVisible()
    await expect(floor(label)).toHaveAttribute('aria-pressed','true')
    await expect(floor(label)).toBeVisible()
    expect(await floor(label).evaluate(button=>button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    await checkTargets(pins)
    expect(await map.evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBeTruthy()
    await page.screenshot({path:info.outputPath(label+'.png')})
  }
  await expect(map.getByRole('button',{name:/قاعة المذاكرة/})).toHaveCount(0)
  await floor('الأرضي').click()
  await floor('الأرضي').press('ArrowLeft')
  await expect(floor('الأول')).toBeFocused({timeout:3000})
  await expect(floor('الأول')).toHaveAttribute('aria-pressed','true')
  await page.keyboard.press('End')
  await expect(floor('الثاني · الأنشطة')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(floor('الأرضي')).toBeFocused()
  const pin=pins.nth(4)
  if(info.project.use.hasTouch) await pin.tap()
  else await pin.press('Enter')
  await expect(map.getByRole('region',{name:/مسؤولة الامتحانات والالتماسات/})).toBeFocused()
  const last=map.getByRole('button',{name:/مسؤولة الدعم الفني/}).last()
  if(info.project.use.hasTouch) await last.tap()
  else await last.press('Enter')
  const selected=map.getByRole('region',{name:/مسؤولة الدعم الفني/})
  await expect(selected).toBeFocused()
  await expect(floor('انتقل الآن')).toBeInViewport({ratio:.98})
  await expect(map).toBeVisible()
  await page.screenshot({path:info.outputPath('selected.png')})
  await page.keyboard.press('Tab')
  await expect(floor('انتقل الآن')).toBeFocused()
  const search=map.getByRole('searchbox')
  await search.fill('مكتب الدكتور محمد')
  await expect(map.getByText('مكتب الدكتور محمد — مدير الأكاديمية · الأول')).toBeVisible()
  await search.press('Enter')
  await expect(map.getByRole('region',{name:/مكتب الدكتور محمد/})).toBeFocused()
  await expect(map).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(map).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('WebGL | first view, lift, context recovery and movement preserve the scene',async({page},info)=>{
  const models=['/campus/models/man-suit.glb','/campus/models/campus-receptionist.glb']
  const firstAssets:string[]=[]
  page.on('request',r=>{
    const path=new URL(r.url()).pathname
    if(models.includes(path)||path==='/campus/tex/marble.webp')firstAssets.push(path)
  })
  await page.addInitScript(()=>{
    const counters={links:0,buffer:0,start:0,linkedAtReady:0,maxBatch:0}
    // Count consecutive program links before Three synchronously asks for
    // diagnostics. This tests batching without a device-specific time limit.
    let pending=0
    const check=WebGL2RenderingContext.prototype.getProgramInfoLog
    WebGL2RenderingContext.prototype.getProgramInfoLog=function(program){
      pending=0
      return check.call(this,program)
    }
    const link=WebGL2RenderingContext.prototype.linkProgram
    WebGL2RenderingContext.prototype.linkProgram=function(program){
      if(this.canvas instanceof HTMLCanvasElement && this.canvas.matches('main > canvas')){
        counters.links++
        if(!counters.start)counters.maxBatch=Math.max(counters.maxBatch,++pending)
      }
      return link.call(this,program)
    }
    const observer=new MutationObserver(changes=>{
      const live=document.querySelector('main[data-campus-live] > canvas')
      if(!live)return
      if(!counters.start){
        counters.start=Math.round(performance.now())
        counters.linkedAtReady=counters.links
      }
      for(const change of changes) if(change.target===live) counters.buffer++
      live.setAttribute('data-perf-test',JSON.stringify(counters))
    })
    observer.observe(document,{subtree:true,attributes:true,attributeFilter:['width','height','data-campus-live']})
  })
  await page.goto('/campus',{waitUntil:'domcontentloaded'})
  const canvas=page.locator('main[data-campus-live] > canvas')
  await expect(canvas).toHaveAttribute('data-floor','0',{timeout:140000})
  const metrics=async()=>JSON.parse((await canvas.getAttribute('data-perf-test'))!)
  const before=await metrics()
  console.log(info.project.name,'entrance',before,'requests',firstAssets)
  expect(before.maxBatch).toBeGreaterThan(1)
  for(const path of models)expect.soft(firstAssets.filter(asset=>asset===path)).toHaveLength(1)
  const lift=page.getByRole('button',{name:'المصعد ↕'})
  const mapButton=page.getByRole('button',{name:'الخريطة',exact:true})
  const targets=await Promise.all([mapButton,lift].map(b=>b.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return {height:r.height,visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}
  })))
  console.log(info.project.name,'map/lift',targets)
  for(const target of targets){
    expect.soft(target.height).toBeGreaterThanOrEqual(44)
    expect.soft(target.visible).toBe(true)
  }
  for(const floor of [1,2,0]){
    await lift.click()
    const dialog=page.getByRole('dialog',{name:/المصعد/})
    const button=dialog.getByRole('button').nth(3-floor)
    await button.evaluate(b=>b.addEventListener('click',()=>document.documentElement.dataset.liftTest=String(performance.now()),{once:true}))
    await button.click()
    await expect(canvas).toHaveAttribute('data-floor',String(floor),{timeout:60000})
    const time=await page.evaluate(()=>Math.round(performance.now()-Number(document.documentElement.dataset.liftTest)))
    console.log(info.project.name,'floor',floor,'ms to observed frame',time,'buffer writes',(await metrics()).buffer-before.buffer)
    await expect(canvas).toBeFocused()
  }
  expect.soft((await metrics()).buffer).toBe(before.buffer)
  const start=await canvas.getAttribute('data-position')
  await page.keyboard.down('ArrowUp')
  try {await expect(canvas).not.toHaveAttribute('data-position',start!,{timeout:60000})}
  finally {await page.keyboard.up('ArrowUp')}
  await mapButton.click()
  await expect(page.getByRole('dialog',{name:'خريطة المقر'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(mapButton).toBeFocused()
  const w=page.viewportSize()!.width
  await page.setViewportSize({width:w+32,height:page.viewportSize()!.height})
  await expect(canvas).toHaveJSProperty('clientWidth',w+32,{timeout:90000})
  await expect(canvas).toHaveJSProperty('width',w+32,{timeout:90000})
  console.log(info.project.name,'resized',w+32,'buffer writes',(await metrics()).buffer-before.buffer)

  // Exercise an actual WebGL loss and restoration on the already-mounted
  // Chromium software-rendered scene. This is not a physical phone test.
  const previousFloor=await canvas.getAttribute('data-floor')
  const previousRoom=await canvas.getAttribute('data-room')
  const previousPosition=await canvas.getAttribute('data-position')
  await canvas.evaluate(node=>{
    const element=node as HTMLCanvasElement
    const gl=element.getContext('webgl2')
    const loss=gl?.getExtension('WEBGL_lose_context')
    if(!gl||!loss)throw new Error('WEBGL_lose_context unavailable in the required scene test')
    element.dataset.recoveryTest='mounted'
    element.dataset.recoveryEvents=''
    element.addEventListener('webglcontextlost',()=>{
      element.dataset.recoveryEvents='lost'
      // Restore from within the page, not a delayed remote browser command:
      // the application intentionally switches to fallback after four seconds.
      setTimeout(()=>loss.restoreContext(),250)
    },{once:true})
    element.addEventListener('webglcontextrestored',()=>{
      element.dataset.recoveryEvents+=' restored'
    },{once:true})
    loss.loseContext()
  })
  await expect(canvas).toHaveAttribute('data-recovery-events','lost restored',{timeout:15000})
  await expect(canvas).toHaveAttribute('data-webgl-context','restored')
  await expect(canvas).toHaveAttribute('data-recovery-test','mounted')
  await expect(canvas).toHaveAttribute('data-floor',previousFloor!)
  await expect(canvas).toHaveAttribute('data-room',previousRoom!)
  await expect(page.getByText(/توقّف العرض ثلاثي الأبعاد لحظيًا/)).toHaveCount(0)
  await expect(page.getByRole('heading',{name:/تعذّر تشغيل العرض/})).toHaveCount(0)
  const restoredPosition=(await canvas.getAttribute('data-position'))!.split(',').map(Number)
  const oldPosition=previousPosition!.split(',').map(Number)
  expect(Math.hypot(restoredPosition[0]-oldPosition[0],restoredPosition[1]-oldPosition[1])).toBeLessThan(.25)

  // A changed canvas position requires a resumed render frame. Mobile uses
  // CDP touch input on the real joystick, not ArrowUp in a small viewport.
  const restored=await canvas.getAttribute('data-position')
  if(info.project.use.hasTouch){
    const joystick=page.getByRole('application',{name:'عصا تحكم المشي'})
    const box=await joystick.boundingBox()
    expect(box).not.toBeNull()
    // The previous run detected no movement. Distinguish hit testing,
    // pointer dispatch, joystick UI and avatar motion rather than masking it
    // with keyboard input. Start off-centre in the direction that retraces
    // the earlier ArrowUp walk, with the same explicit touch contact ID.
    const x=box!.x+box!.width/2,y=box!.y+box!.height*.72
    const geometry=await joystick.evaluate((el,{x,y})=>{
      const target=document.elementFromPoint(x,y)
      const knob=el.lastElementChild as HTMLElement
      const events:string[]=[]
      el.setAttribute('data-touch-test','')
      for(const type of ['pointerdown','pointermove','pointerup','pointercancel','gotpointercapture']){
        el.addEventListener(type,event=>{
          const p=event as PointerEvent
          events.push(`${type}:${p.pointerType}:${p.pointerId}`)
          el.setAttribute('data-touch-test',events.slice(-12).join(','))
        },{capture:true})
      }
      return {hit:!!target&&el.contains(target),target:target?.tagName,scale:window.visualViewport?.scale??1,
        touchAction:getComputedStyle(el).touchAction,neutral:knob.style.transform}
    },{x,y})
    console.log(info.project.name,'touch geometry',geometry,box)
    expect(geometry.hit,'the touch point must hit the joystick, not an overlay').toBe(true)
    expect(geometry.touchAction).toBe('none')
    const cdp=await page.context().newCDPSession(page)
    const point={x,y,id:1,radiusX:1,radiusY:1,force:1}
    const knob=joystick.locator(':scope > div').last()
    try{
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]})
      await expect(joystick).toHaveAttribute('data-touch-test',/pointerdown:touch:/,{timeout:15000})
      await expect.poll(()=>knob.evaluate(el=>(el as HTMLElement).style.transform)).not.toBe(geometry.neutral)
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...point,y:y+box!.height*.08}]})
      await expect(joystick).toHaveAttribute('data-touch-test',/pointermove:touch:/,{timeout:15000})
      await expect(joystick).not.toHaveAttribute('data-touch-test',/pointercancel/)
      await expect(canvas).not.toHaveAttribute('data-position',restored!,{timeout:60000})
    }finally{
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
      await cdp.detach()
      console.log(info.project.name,'touch evidence',await joystick.getAttribute('data-touch-test'),await knob.evaluate(el=>(el as HTMLElement).style.transform))
    }
    await expect(joystick).toHaveAttribute('data-touch-test',/pointerup:touch:/)
    await expect.poll(()=>knob.evaluate(el=>(el as HTMLElement).style.transform)).toBe(geometry.neutral)
  }else{
    await canvas.focus()
    await page.keyboard.down('ArrowDown')
    try{await expect(canvas).not.toHaveAttribute('data-position',restored!,{timeout:60000})}
    finally{await page.keyboard.up('ArrowDown')}
  }
  const newSize=page.viewportSize()!
  await page.setViewportSize({width:newSize.height,height:newSize.width})
  await expect(canvas).toHaveJSProperty('clientWidth',newSize.height,{timeout:60000})
  await expect(canvas).toHaveAttribute('data-floor',previousFloor!)
  await page.setViewportSize(newSize)
  await expect(canvas).toHaveJSProperty('clientWidth',newSize.width,{timeout:60000})
  await expect(canvas).toHaveAttribute('data-recovery-test','mounted')
  await expect.poll(()=>canvas.evaluate(node=>{
    const el=node as HTMLCanvasElement,ratio=Number(el.dataset.pixelRatio)
    return Math.abs(el.width-el.clientWidth*ratio)<=2 && Math.abs(el.height-el.clientHeight*ratio)<=2 && Number(el.dataset.drawCalls)>0
  })).toBe(true)
  console.log(info.project.name,'software WebGL context lost/restored, position retained, movement and resize verified')
  // A software-rendered Chromium compositor can starve screenshot capture
  // even after every functional assertion above has succeeded. Keep the
  // optional image if available and report a capture timeout explicitly;
  // never suppress a navigation, context, movement, or buffer assertion.
  try {
    await canvas.screenshot({path:info.outputPath('restored-context.png'),timeout:30000,animations:'disabled'})
  } catch(error) {
    if(!(error instanceof Error) || error.name!=='TimeoutError') throw error
    console.log(info.project.name,'optional restored-context image not captured: compositor timeout')
  }
})
