import {expect,test} from '@playwright/test'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createRequire} from 'node:module'

const origin='http://localhost:8126'
let dir:string,script:string,css:string
test.beforeAll(async()=>{
  dir=mkdtempSync(join(process.cwd(),'.manual-unit-book-browser-'))
  const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
  writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {ManualUnitWorkspace} from '@/components/aact/ManualUnitWorkspace'
import {BookSubmissionWorkspace} from '@/components/aact/BookSubmissionWorkspace'
createRoot(document.getElementById('root')!).render(location.pathname.startsWith('/units')?<ManualUnitWorkspace cohortOnly={location.pathname==='/units/cohort-only'}/>:<BookSubmissionWorkspace admin={location.pathname==='/admin'}/>)`)
  execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
  script=readFileSync(output,'utf8')
  const requireModule=createRequire(join(process.cwd(),'package.json')),tailwind=requireModule('@tailwindcss/postcss')
  const cssPath=join(process.cwd(),'src/app/globals.css')
  css=(await requireModule('postcss')([(tailwind.default??tailwind)({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
})
test.afterAll(()=>{if(dir)rmSync(dir,{recursive:true,force:true})})
test.beforeEach(async({page})=>{
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url())
    if(u.origin!==origin)return route.abort()
    if(['/units','/units/cohort-only','/staff','/admin'].includes(u.pathname))return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root"></main><script type="module" src="/fixture.js"></script></html>'})
    if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:script})
    if(u.pathname==='/fixture.css')return route.fulfill({contentType:'text/css',body:css})
    if(u.pathname==='/favicon.ico')return route.fulfill({status:204})
    return route.abort()
  })
})
test('manual unit rows stay aligned after deleting non-final rows and review is reset by edits; book delivery retains identity on retry',async({page})=>{
  test.setTimeout(120_000)
    const program={id:'p',titleAr:'برنامج اختبار',semestersCount:2}
    const unit={id:'u',revision:'r1',order:1,semester:1,sourceBookId:null,title:'وحدة اختبار',summary:'ملخص',objectives:'["هدف"]',
      content:JSON.stringify([{heading:'المحور الأول',body:'شرح أول',pageRefs:['11']},{heading:'المحور الثاني',body:'شرح ثان',pageRefs:['22']}]),
      studyGuides:[{status:'DRAFT',title:'دليل',overview:'نظرة عامة',objectives:'["هدف"]',keyTerms:'["مفهوم"]',sections:JSON.stringify([{title:'دليل أول',summary:'شرح',outcomes:['مخرج أول'],pageRefs:['33']},{title:'دليل ثان',summary:'شرح',outcomes:['مخرج ثان'],pageRefs:['44']}]),activities:'["نشاط"]',discussionQuestions:'["نقاش"]',sourceKnowledgeIds:'[]'}],
      exam:{title:'اختبار',passScore:60,_count:{attempts:0},questions:[1,2,3,4].map(i=>({id:'q'+i,type:'MCQ',text:'سؤال رقم '+i,options:JSON.stringify(['خيار '+i+' أ','خيار '+i+' ب']),correctAnswer:'1',points:10}))}}
    let saved:any=null,submission:any=null,firstComplete=true
    const writes:any[]=[],chunks=new Map<number,Buffer>()
    const sample=Buffer.from('Manual resource.\n'.repeat(350000))
    await page.route(origin+'/api/**',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/api/supervisor/cohort-unit-drafts')return route.fulfill({json:{cohorts:[]}})
      if(u.pathname==='/api/supervisor/manual-units'){
        if(route.request().method()==='GET')return route.fulfill({json:u.searchParams.has('programId')?{program,units:[unit],books:[]}:{programs:[program]}})
        saved=route.request().postDataJSON()
        return route.fulfill({json:{ok:true,message:'تم حفظ الحزمة'}})
      }
      if(u.pathname==='/api/supervisor/book-submissions'){
        if(route.request().method()==='GET'){
          if(u.searchParams.has('download')){
            const bytes=chunks.get(Number(u.searchParams.get('index')))
            return bytes?route.fulfill({contentType:'application/octet-stream',body:bytes}):route.fulfill({status:404})
          }
          return route.fulfill({json:{programs:[program],submissions:submission&&submission.status!=='UPLOADING'?[submission]:[]}})
        }
        const b=route.request().postDataJSON();writes.push(b)
        if(b.action==='start'){
          if(!submission)submission={id:b.submissionId,title:b.title,programTitle:program.titleAr,supervisorName:'محاضر اختبار',size:b.size,fileName:b.fileName,status:'UPLOADING'}
          return route.fulfill({json:{ok:true,status:submission.status}})
        }
        if(b.action==='chunk'){chunks.set(b.index,Buffer.from(b.chunk,'base64'));return route.fulfill({json:{ok:true}})}
        if(b.action==='complete'){
          if(firstComplete){firstComplete=false;return route.fulfill({status:409,json:{error:'أعد المحاولة'}})}
          submission.status='SUBMITTED';return route.fulfill({json:{ok:true,status:'SUBMITTED'}})
        }
        if(b.action==='review'){submission.status=b.status;submission.adminNote=b.adminNote;return route.fulfill({json:{ok:true,status:b.status}})}
      }
      return route.abort()
    })
    await page.setViewportSize({width:390,height:840})
    await page.goto(origin+'/units')
    await page.getByRole('button',{name:'تعديل الوحدة وامتحانها'}).click()
    const modal=page.getByRole('dialog')
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('alert')).toContainText('يجب فحص امتحانها')
    await modal.getByRole('button',{name:'إزالة المحور',exact:true}).first().click()
    await expect(modal.getByLabel('عنوان المحور 1',{exact:true})).toHaveValue('المحور الثاني')
    await expect(modal.getByLabel('مراجع الصفحات (اختياري)',{exact:true}).first()).toHaveValue('22')
    await modal.locator('section').filter({hasText:'٢. الدليل الدراسي'}).getByRole('button',{name:'إزالة المحور',exact:true}).first().click()
    await expect(modal.getByLabel('محور الدليل 1',{exact:true})).toHaveValue('دليل ثان')
    await expect(modal.getByLabel('مخرجات المحور',{exact:true})).toHaveValue('مخرج ثان')
    await modal.getByRole('button',{name:'حذف السؤال',exact:true}).first().click()
    await expect(modal.getByLabel('نص السؤال',{exact:true}).first()).toHaveValue('سؤال رقم 2')
    await expect(modal.getByLabel('خيارات الإجابة',{exact:true}).first()).toHaveValue('خيار 2 أ\nخيار 2 ب')
    const review=modal.getByRole('checkbox',{name:/راجعت امتحان الوحدة/})
    await review.check()
    await modal.getByRole('checkbox',{name:/أؤكد أن هذا التعديل/}).check()
    await modal.getByLabel('ملخص الوحدة',{exact:true}).fill('ملخص جديد')
    await expect(review).not.toBeChecked()
    await expect(modal.getByRole('button',{name:'حفظ الوحدة وامتحانها'})).toBeDisabled()
    await review.check()
    await modal.getByRole('button',{name:'حفظ الوحدة وامتحانها'}).click()
    await expect.poll(()=>saved?.summary).toBe('ملخص جديد')
    expect(saved.content.map((s:any)=>[s.heading,s.pageRefs])).toEqual([['المحور الثاني',['22']]])
    expect(saved.guide.sections.map((s:any)=>[s.title,s.outcomes])).toEqual([['دليل ثان',['مخرج ثان']]])
    expect(saved.exam.questions.map((q:any)=>q.id)).toEqual(['q2','q3','q4'])
    expect(saved.exam.questions[0].options).toEqual(['خيار 2 أ','خيار 2 ب'])
    await page.goto(origin+'/staff')
    await page.getByLabel('عنوان الكتاب',{exact:true}).fill('كتاب اختبار')
    await page.locator('input[type=file]').setInputFiles({name:'book.txt',mimeType:'text/plain',buffer:sample})
    await page.getByRole('button',{name:'رفع وتسليم الكتاب'}).click()
    await expect(page.getByRole('alert')).toContainText('أعد المحاولة')
    await page.getByRole('button',{name:'متابعة الرفع'}).click()
    await expect(page.getByText('تم تسليم الكتاب للإدارة. لم يُنشر ولم يبدأ تحليل المحتوى.')).toBeVisible()
    expect(new Set(writes.map(b=>b.submissionId)).size).toBe(1)
    expect(Buffer.concat([...chunks.entries()].sort((a,b)=>a[0]-b[0]).map(([,v])=>v)).equals(sample)).toBe(true)
    await expect(page.getByRole('button',{name:'تنزيل ملف الكتاب'})).toHaveCount(0)
    await page.goto(origin+'/admin')
    await expect(page.getByRole('button',{name:'تنزيل ملف الكتاب'})).toBeVisible()
    expect(sample.length).toBeGreaterThan(5*1024*1024)
    const downloadPromise=page.waitForEvent('download')
    await page.getByRole('button',{name:'تنزيل ملف الكتاب'}).click()
    const download=await downloadPromise
    expect(download.suggestedFilename()).toBe('book.txt')
    const savedFile=await download.path()
    expect(readFileSync(savedFile!).equals(sample)).toBe(true)
    await page.getByLabel('ملاحظة الاستلام / سبب الإعادة').fill('وصل الكتاب')
    await page.getByRole('button',{name:'تأكيد الاستلام'}).click()
    await expect(page.getByText('استلمته الإدارة',{exact:true})).toBeVisible()
    await expect(page.getByRole('button',{name:'تأكيد الاستلام'})).toHaveCount(0)
})

for(const mode of ['shared-available','cohort-available','cohort-only'] as const){
  test('manual authoring keeps its authorized scope: '+mode,async({page})=>{
    const shared=mode==='shared-available',cohortOnly=mode==='cohort-only'
    const program={id:'program-1',titleAr:'برنامج التأليف'}
    const cohort={id:'cohort-1',title:'دفعة التأليف',program,programId:program.id,planRevision:4}
    const requests:string[]=[]
    const fail=(scope:'shared'|'cohort')=>scope==='shared'?'قائمة البرامج غير متاحة':'قائمة الدفعات غير متاحة'
    await page.route(origin+'/api/supervisor/**',async route=>{
      const u=new URL(route.request().url()),isShared=u.pathname==='/api/supervisor/manual-units'
      if(!isShared&&u.pathname!=='/api/supervisor/cohort-unit-drafts')return route.abort()
      requests.push(u.pathname+u.search)
      if(isShared!==shared)return route.fulfill({status:503,json:{error:fail(isShared?'shared':'cohort')}})
      if(!u.search)return route.fulfill({json:isShared?{programs:[program]}:{cohorts:[cohort]}})
      if(u.search!==(isShared?'?programId=program-1':'?cohortId=cohort-1'))return route.fulfill({status:400})
      return route.fulfill({json:{program,units:[],books:[],...(isShared?{}:{cohortId:cohort.id,planRevision:cohort.planRevision,canReview:false})}})
    })
    await page.goto(origin+(cohortOnly?'/units/cohort-only':'/units'))
    const selector=page.getByRole('combobox',{name:shared?'البرنامج':'الدفعة',exact:true})
    await expect(selector).toHaveValue(shared?program.id:cohort.id)
    await expect(page.getByRole('combobox',{name:shared?'الدفعة':'البرنامج',exact:true})).toHaveCount(0)
    await expect(page.getByRole('combobox',{name:'نطاق التأليف'})).toHaveCount(0)
    const create=page.getByRole('button',{name:'إضافة وحدة متكاملة',exact:true})
    await expect(create).toBeEnabled()
    if(cohortOnly){
      expect(requests.some(p=>p.startsWith('/api/supervisor/manual-units'))).toBe(false)
      await expect(page.getByRole('alert')).toHaveCount(0)
    }else{
      const alert=page.getByRole('alert')
      await expect(alert).toContainText(shared?'مسودات الدفعات':'المنهج المشترك')
      await expect(alert).toContainText(fail(shared?'cohort':'shared'))
    }
    await expect(page.getByText('جارٍ تحميل الوحدات…',{exact:true})).toHaveCount(0)
    await create.click()
    const dialog=page.getByRole('dialog')
    await expect(dialog.getByRole('checkbox',{name:shared?/أؤكد أن هذا التعديل للمنهج المشترك/:/أؤكد أن هذه الحزمة خاصة بالدفعة/})).toBeVisible()
    await expect(dialog.getByRole('checkbox',{name:shared?/أؤكد أن هذه الحزمة خاصة بالدفعة/:/أؤكد أن هذا التعديل للمنهج المشترك/})).toHaveCount(0)
  })
}

test('late shared scope cannot stall or retarget a cohort draft already open',async({page})=>{
  const program={id:'p-late',titleAr:'برنامج مشترك'}
  const cohort={id:'c-early',title:'دفعة مبكرة',program,programId:program.id,planRevision:3}
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  await page.route(origin+'/api/supervisor/manual-units',async route=>{
    await gate
    await route.fulfill({json:{programs:[program]}})
  })
  await page.route(origin+'/api/supervisor/cohort-unit-drafts*',route=>
    route.fulfill({json:new URL(route.request().url()).search?
      {program,cohortId:cohort.id,planRevision:3,units:[],books:[],canReview:false}:{cohorts:[cohort]}}))
  try{
    await page.goto(origin+'/units')
    await expect(page.getByRole('combobox',{name:'الدفعة',exact:true})).toHaveValue(cohort.id)
    await page.getByRole('button',{name:'إضافة وحدة متكاملة'}).click()
    const dialog=page.getByRole('dialog')
    await dialog.getByLabel('عنوان الوحدة',{exact:true}).fill('مسودة غير منشورة')
    release()
    // Radix makes the workspace inert behind the dialog, so select the switch by its
    // actual scope option while verifying the late shared list has rendered.
    const switcher=page.locator('select').filter({has:page.locator('option[value="shared"]')})
    await expect(switcher).toHaveValue('cohort')
    await expect(dialog.getByLabel('عنوان الوحدة',{exact:true})).toHaveValue('مسودة غير منشورة')
    await expect(dialog.getByRole('checkbox',{name:/أؤكد أن هذه الحزمة خاصة بالدفعة/})).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('combobox',{name:'نطاق التأليف',exact:true})).toHaveValue('cohort')
  }finally{release()}
})

const stagePath='/api/admin/cohort-curriculum'
const cohortDraftsPath='/api/supervisor/cohort-unit-drafts'
const reviewedUnitId='590b85e9-0a2a-4b3e-8ed9-63d189c241fa'

for(const mode of ['admin-retry','admin-retry-after-reload','admin-conflict','admin-conflict-reload-fails','supervisor'] as const){
  test('cohort curriculum staging on mobile: '+mode,async({page})=>{
    await page.setViewportSize({width:390,height:844})
    const program={id:'p-stage',titleAr:'برنامج تجريبي'}
    const cohort={id:'c-stage',programId:program.id,title:'دفعة الاختبار',planRevision:7,program}
    const other={...cohort,id:'c-other',title:'دفعة أخرى'}
    const written:{cohortId:string;planRevision:number;requestId:string;drafts:{id:string;revision:number}[]}[]=[]
    let reads=0, release!:()=>void
    const gate=new Promise<void>(resolve=>{release=resolve})
    const admin=mode!=='supervisor'
    const conflicts=mode.startsWith('admin-conflict')
    const reloadRetry=mode==='admin-retry-after-reload'
    const storedVersions=new Map<string,number>()
    await page.route(origin+cohortDraftsPath+'*',async route=>{
      const cohortId=new URL(route.request().url()).searchParams.get('cohortId')
      if(!cohortId)return route.fulfill({json:{cohorts:[cohort,other]}})
      const refresh=++reads>1&&conflicts
      if(reads===2&&mode==='admin-conflict-reload-fails')return route.fulfill({status:503,json:{error:'القائمة غير متاحة'}})
      const planRevision=refresh?8:7
      const draft={cohortId,planRevision,id:reviewedUnitId,title:'وحدة راجعتها الإدارة',revision:refresh?'6':'5',status:'REVIEWED',semester:1}
      return route.fulfill({json:{program,cohortId,planRevision,canReview:admin,books:[],units:[
        draft,
        {...draft,id:'6dc8fbfa-bc10-446c-931f-1558f741eb0c',title:'مسودة لم تُراجع',status:'DRAFT'},
        {...draft,id:'faba910f-00d1-4863-b535-cb82974b47b9',title:'مراجعة بخطة قديمة',planRevision:planRevision-1},
      ]}})
    })
    await page.route(origin+stagePath,async route=>{
      expect(route.request().method()).toBe('POST')
      const request=route.request().postDataJSON()
      written.push(request)
      if(reloadRetry&&!storedVersions.has(request.requestId))storedVersions.set(request.requestId,11+storedVersions.size+1)
      if(written.length===1){
        await gate
        return route.fulfill({status:conflicts?409:503,json:{error:conflicts?'تغير إصدار الخطة':'تعذر تأكيد الطلب'}})
      }
      const revision=storedVersions.get(request.requestId)??12
      return route.fulfill({status:conflicts?201:200,json:{ok:true,version:{id:request.requestId,revision,activatedAt:null,replayed:mode==='admin-retry'||(reloadRetry&&revision===12)},message:'حُفظ إصدار المنهج للمراجعة النهائية. لم يُنشر للطلاب.'}})
    })
    try{
      await page.route(origin+'/api/supervisor/manual-units',route=>route.fulfill({json:{programs:[]}}))
      await page.goto(origin+(admin?'/units/cohort-only':'/units'))
      await expect(page.getByText('وحدة راجعتها الإدارة',{exact:true})).toBeVisible()
      const panel=page.getByRole('region',{name:'إعداد إصدار منهج الدفعة'})
      if(!admin){
        await expect(panel).toHaveCount(0)
        await expect(page.getByRole('button',{name:'تأكيد المراجعة'})).toHaveCount(0)
        expect(written).toHaveLength(0)
        return
      }
      await expect(panel).toBeVisible()
      await expect(panel).toContainText('لا يُنشر للطلاب ولا يؤثر على الدرجات')
      const overflow=await panel.evaluate(element=>element.scrollWidth>element.clientWidth)
      expect(overflow).toBe(false)
      const checks=panel.getByRole('checkbox')
      await expect(checks).toHaveCount(1)
      await expect(checks).toHaveAccessibleName('وحدة راجعتها الإدارة (المراجعة 5)')
      const stage=panel.getByRole('button',{name:'حفظ إصدار للمراجعة النهائية'})
      await expect(stage).toBeDisabled()
      await checks.check()
      await stage.click()
      await expect.poll(()=>written.length).toBe(1)
      await expect(stage).toBeDisabled()
      await expect(checks).toBeDisabled()
      await expect(page.getByRole('combobox',{name:'الدفعة',exact:true})).toBeDisabled()
      await expect(page.getByRole('button',{name:'تأكيد المراجعة'}).first()).toBeDisabled()
      await stage.evaluate((button:HTMLButtonElement)=>button.click())
      expect(written[0]).toEqual({cohortId:cohort.id,planRevision:7,requestId:expect.stringMatching(/^[0-9a-f-]{36}$/),drafts:[{id:reviewedUnitId,revision:5}]})
      release()
      if(conflicts){
        await expect(page.getByRole('alert')).toContainText('تغير إصدار الخطة')
        if(mode==='admin-conflict-reload-fails'){
          await expect(page.getByRole('alert')).toContainText('لم تُحمّل بيانات الدفعة')
          await expect(panel).toHaveCount(0)
          await page.getByRole('button',{name:'إعادة تحميل الوحدات'}).click()
        }
        await expect(panel).toContainText('خطة الدفعة رقم 8')
        await expect(checks).not.toBeChecked()
        await expect(stage).toBeDisabled()
        expect(reads).toBe(mode==='admin-conflict-reload-fails'?3:2)
        await expect(checks).toHaveAccessibleName('وحدة راجعتها الإدارة (المراجعة 6)')
        await checks.check()
      }else{
        await expect(page.getByRole('alert')).toContainText('تعذر تأكيد الطلب')
        if(reloadRetry){
          expect(storedVersions.size).toBe(1)
          await page.reload()
          await expect(checks).not.toBeChecked()
          await checks.check()
        }
      }
      await stage.click()
      await expect(page.getByRole('status')).toContainText('لم يُنشر للطلاب. رقم إصدار المنهج: 12.')
      await expect(stage).toBeDisabled()
      expect(written).toHaveLength(2)
      if(conflicts){
        expect(written[1]).toEqual({cohortId:cohort.id,planRevision:8,requestId:expect.any(String),drafts:[{id:reviewedUnitId,revision:6}]})
        expect(written[1].requestId).not.toBe(written[0].requestId)
      }else expect(written[1]).toEqual(written[0])
      if(reloadRetry)expect(storedVersions.size).toBe(1)
    }finally{release()}
  })
}

test('admin reads the saved version history after reload and changing cohort, without another save',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  const program={id:'p-ledger',titleAr:'برنامج اختبار'}
  const A={id:'qa-A',programId:program.id,title:'الدفعة الأولى',planRevision:7,program}
  const B={...A,id:'qa-B',title:'الدفعة الثانية'}
  let writes=0
  await page.route(origin+stagePath,async route=>{writes++;await route.abort()})
  await page.route(origin+cohortDraftsPath+'*',async route=>{
    const cohortId=new URL(route.request().url()).searchParams.get('cohortId')
    if(!cohortId)return route.fulfill({json:{cohorts:[A,B]}})
    const isA=cohortId===A.id
    return route.fulfill({json:{program,cohortId,planRevision:7,canReview:true,books:[],units:[],curriculumVersions:[
      {id:cohortId+'-version',revision:isA?12:3,planRevision:isA?6:7,createdAt:'2026-12-09T20:00:00Z',activatedAt:null},
    ]}})
  })
  await page.goto(origin+'/units/cohort-only')
  const history=page.getByRole('region',{name:'إصدارات المنهج المحفوظة'})
  await expect(history).toContainText('الإصدار 12')
  await expect(history).toContainText('خطة مختلفة عن الخطة الحالية')
  await expect(history).toContainText('غير منشور')
  await page.reload()
  await expect(history).toContainText('الإصدار 12')
  await page.getByRole('combobox',{name:'الدفعة',exact:true}).selectOption(B.id)
  await expect(history).toContainText('الإصدار 3')
  await expect(history).not.toContainText('الإصدار 12')
  expect(await history.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
  expect(writes).toBe(0)
})

test('admin reads immutable unit content and answer key on mobile; a delayed response cannot follow the admin to another cohort',async({page})=>{
  await page.setViewportSize({width:390,height:844})
  const program={id:'snapshot-program',titleAr:'برنامج اختبار'}
  const A={id:'snapshot-a',programId:program.id,title:'الدفعة الأولى',planRevision:7,program}
  const B={...A,id:'snapshot-b',title:'الدفعة الثانية'}
  const version=(c:string)=>({id:c+'-saved',revision:c===A.id?12:3,planRevision:7,createdAt:'2026-12-09T20:00:00Z',activatedAt:null})
  let release!:()=>void, seenA=0
  const blocked=new Promise<void>(resolve=>{release=resolve})
  await page.route(origin+cohortDraftsPath+'*',async route=>{
    const cohortId=new URL(route.request().url()).searchParams.get('cohortId')
    if(!cohortId)return route.fulfill({json:{cohorts:[A,B]}})
    return route.fulfill({json:{program,cohortId,planRevision:7,canReview:true,books:[],units:[],curriculumVersions:[version(cohortId)]}})
  })
  await page.route(origin+stagePath+'*',async route=>{
    expect(route.request().method()).toBe('GET')
    const query=new URL(route.request().url()).searchParams, cohortId=query.get('cohortId')!
    expect(query.get('versionId')).toBe(version(cohortId).id)
    const outline={id:cohortId+'-unit',title:cohortId===A.id?'وحدة النسخة الأولى':'وحدة النسخة الثانية',semester:1,revision:2}
    if(!query.has('draftId'))return route.fulfill({json:{version:version(cohortId),units:[outline]}})
    expect(query.get('draftId')).toBe(outline.id)
    if(cohortId===A.id){seenA++;await blocked}
    return route.fulfill({json:{version:version(cohortId),unit:{...outline,summary:cohortId===A.id?'محتوى قديم للدفعة الأولى':'ملخص النسخة المحفوظة',
      objectives:['هدف موثّق'],content:[{heading:'المحور المحفوظ',body:'نص المنهج المحفوظ',pageRefs:['17']}],
      guide:{title:'الدليل الأصلي',overview:'مقدمة الدليل',objectives:['هدف'],keyTerms:['مصطلح'],sections:[],activities:['تمرين'],discussionQuestions:['سؤال مناقشة؟']},
      exam:{title:'الامتحان الأصلي',passScore:60,questions:[{type:'MCQ',text:'سؤال ثابت؟',options:['الخيار الصحيح','خيارات أخرى'],correctAnswer:'0',points:10}]},
    }}})
  })
  try{
    await page.goto(origin+'/units/cohort-only')
    await page.getByRole('button',{name:'عرض محتوى الإصدار 12'}).click()
    const panel=page.getByRole('region',{name:'محتوى الإصدار المحفوظ'})
    await panel.getByRole('combobox',{name:'وحدة الإصدار المحفوظ'}).selectOption(A.id+'-unit')
    await expect.poll(()=>seenA).toBe(1)
    await page.getByRole('combobox',{name:'الدفعة',exact:true}).selectOption(B.id)
    await expect(panel).toHaveCount(0)
    await page.getByRole('button',{name:'عرض محتوى الإصدار 3'}).click()
    await panel.getByRole('combobox',{name:'وحدة الإصدار المحفوظ'}).selectOption(B.id+'-unit')
    await expect(panel).toContainText('نص المنهج المحفوظ')
    release()
    await panel.getByText('امتحان الوحدة المحفوظ',{exact:true}).click()
    await expect(panel.getByText('الإجابة الصحيحة: الخيار الصحيح')).toBeVisible()
    await expect(panel).not.toContainText('محتوى قديم للدفعة الأولى')
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true)
    await panel.getByRole('button',{name:'إغلاق محتوى الإصدار'}).click()
    await expect(panel).toHaveCount(0)
  }finally{release()}
})

for(const resolution of [{name:'mobile',width:390,height:840},{name:'laptop',width:1366,height:900}]){
  test('book receipt survives a lost completion response and actual reload: '+resolution.name,async({page})=>{
    type Handoff={id:string;title:string;status:'UPLOADING'|'SUBMITTED'|'RECEIVED'}
    const program={id:'qa-book-recovery',titleAr:'برنامج اختبار الإيصال',semestersCount:1}
    const saved=new Map<string,Handoff>()
    const events:Array<{action:string;id:string}>=[]
    const receiptReads:string[]=[]
    const committed:string[]=[]
    await page.route(url=>url.origin===origin&&url.pathname==='/api/supervisor/book-submissions',async route=>{
      const request=route.request(),url=new URL(request.url())
      if(request.method()==='GET'){
        const receiptId=url.searchParams.get('receipt')
        if(receiptId){
          receiptReads.push(receiptId)
          const receipt=saved.get(receiptId)
          return receipt?route.fulfill({json:{receipt}}):route.fulfill({status:404,json:{error:'إيصال التسليم غير موجود'}})
        }
        // Recovery cannot rely on a paginated/current list returning the original.
        return route.fulfill({json:{programs:[program],submissions:[],pendingUploads:[]}})
      }
      const input=request.postDataJSON() as {action:string;submissionId:string;title?:string}
      const id=input.submissionId
      events.push({action:input.action,id})
      if(input.action==='start'&&input.title){
        if(!saved.has(id))saved.set(id,{id,title:input.title,status:'UPLOADING'})
        return route.fulfill({json:{ok:true,status:saved.get(id)?.status}})
      }
      const row=saved.get(id)
      if(!row)return route.fulfill({status:404,json:{error:'تسليم اختبار غير موجود'}})
      if(input.action==='chunk')return route.fulfill({json:{ok:true}})
      if(input.action==='complete'){
        if(row.status==='UPLOADING'){
          row.status='SUBMITTED'
          committed.push(id)
        }
        // Lose the response for this operation and each automatic HTTP retry.
        // The committed data above is written only once.
        if(id===committed[0])return route.abort('connectionreset')
        return route.fulfill({json:{ok:true,status:row.status}})
      }
      return route.fulfill({status:400,json:{error:'إجراء غير متوقع في الاختبار'}})
    })
    await page.setViewportSize({width:resolution.width,height:resolution.height})
    await page.goto(origin+'/staff')
    const titleField=page.getByLabel('عنوان الكتاب',{exact:true})
    const fileField=page.locator('input[type=file]')
    const submit=page.getByRole('button',{name:'رفع وتسليم الكتاب',exact:true})
    const firstTitle='كتاب اختبار الإيصال الأول'
    await titleField.fill(firstTitle)
    await fileField.setInputFiles({name:'first.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic receipt fixture only.\n')})
    await submit.click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByRole('button',{name:'متابعة الرفع',exact:true})).toBeVisible()
    expect(committed).toHaveLength(1)
    const receiptId=committed[0]
    expect(saved.get(receiptId)?.status).toBe('SUBMITTED')
    expect(events.slice(0,2)).toEqual(['start','chunk'].map(action=>({action,id:receiptId})))
    expect(events.slice(2)).toHaveLength(3)
    expect(events.slice(2).every(event=>event.id===receiptId&&event.action==='complete')).toBe(true)
    const firstWriteCount=events.length

    await page.reload()
    const recovered=page.getByRole('region',{name:'إيصال التسليم السابق',exact:true})
    await expect(recovered.getByText(firstTitle+' — بانتظار استلام الإدارة',{exact:true})).toBeVisible()
    await expect(recovered.getByRole('status')).toContainText('لا حاجة لإعادة رفعه')
    expect(receiptReads).toEqual([receiptId])
    await expect(titleField).toBeDisabled()
    await expect(fileField).toBeDisabled()
    await expect(submit).toBeDisabled()
    expect(saved.size).toBe(1)
    expect(events).toHaveLength(firstWriteCount)

    await recovered.getByRole('button',{name:'فهمت، تسليم كتاب آخر',exact:true}).click()
    await expect(recovered).toHaveCount(0)
    await expect(titleField).toBeEnabled()
    expect(events).toHaveLength(firstWriteCount)
    await titleField.fill('كتاب مختلف باختيار المشرف')
    await fileField.setInputFiles({name:'second.txt',mimeType:'text/plain',buffer:Buffer.from('A distinct intentional submission.\n')})
    await submit.click()
    await expect(page.getByRole('status').filter({hasText:'تم تسليم الكتاب للإدارة'})).toBeVisible()
    expect(committed).toHaveLength(2)
    const secondId=committed[1]
    expect(secondId).not.toBe(receiptId)
    expect(saved.size).toBe(2)
    expect(events.slice(firstWriteCount)).toEqual(['start','chunk','complete'].map(action=>({action,id:secondId})))
  })
}
