import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

test('isolated material intake: admin delegates one source and the assigned lecturer submits it',async({page},testInfo)=>{
  page.setDefaultTimeout(15_000)
  const dir=mkdtempSync(join(process.cwd(),'.cohort-intake-browser-'))
  const origin='http://cohort-intake.test'
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  try{
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {OwnCohortMaterialIntake} from '@/components/aact/CohortMaterialIntake'
import {LearningMaterialsWorkspace} from '@/components/aact/LearningMaterialsWorkspace'
createRoot(document.getElementById('root')!).render(location.pathname==='/admin'?<LearningMaterialsWorkspace programId="p" admin/>:<OwnCohortMaterialIntake/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const requireModule=createRequire(join(process.cwd(),'package.json')),tailwind=requireModule('@tailwindcss/postcss')
    const cssPath=join(process.cwd(),'src/app/globals.css')
    const css=(await requireModule('postcss')([(tailwind.default??tailwind)({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
    let assigned=false,received=false
    const dueAt='2030-01-01T10:00:00.000Z'
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin){
        if(url.pathname==='/admin'||url.pathname==='/lecturer')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>'})
        if(url.pathname==='/fixture.css')return route.fulfill({contentType:'text/css',body:css})
        if(url.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(output,'utf8')})
        if(url.pathname==='/favicon.ico')return route.fulfill({status:204})
        if(url.pathname==='/api/learning-materials'){
          if(route.request().method()==='GET'){
            if(url.searchParams.get('view')==='assigned'){
              const materials=assigned&&!received?[{id:'m',title:'مادة اختبار',semester:1,dueAt,cohortTitle:'الدفعة الأولى',revision:2,book:{id:'bk',title:'كتاب محدد'}}]:[]
              return route.fulfill({json:{materials}})
            }
            expect(url.searchParams.get('programId')).toBe('p')
            const intake=assigned?{active:true,cohortId:'c',lecturerId:'l',sourceBookId:'bk',assignmentRevision:4}:null
            return route.fulfill({json:{intakeCandidates:[{cohortId:'c',lecturerId:'l',revision:4,cohort:{title:'الدفعة الأولى'},lecturer:{name:'محاضر اختبار'}}],materials:[{id:'m',title:'مادة اختبار',semester:1,dueAt,status:'EXPECTED',revision:assigned?2:1,book:null,sourcePresent:false,overdue:false,releasedAt:null,releaseCohortId:null,intake}],books:[{id:'bk',title:'كتاب محدد',semester:1,linkReadStatus:null}],lectures:[],cohorts:[],canPlan:true,releaseEnabled:false,semestersCount:2}})
          }
          const body=route.request().postDataJSON()
          if(!assigned){expect(body).toEqual({materialId:'m',revision:1,action:'assignIntake',cohortId:'c',lecturerId:'l',bookId:'bk',assignmentRevision:4,reason:'تسليم هذا المصدر'});assigned=true}
          else {expect(body).toEqual({action:'receive',materialId:'m',revision:2,bookId:'bk'});received=true}
          return route.fulfill({json:{ok:true}})
        }
      }
      errors.push(url.pathname+url.search);return route.abort()
    })
    for(const width of [320,390,1348]){
      assigned=false;received=false
      await page.setViewportSize({width,height:850});await page.goto(origin+'/admin')
      await page.getByText('تكليف محاضر دفعة بتسليم هذه المادة').click()
      await page.getByLabel('تكليف الدفعة النشط').selectOption({label:'الدفعة الأولى / محاضر اختبار'})
      await page.getByLabel('الكتاب المحدد للتسليم').selectOption('bk')
      await expect(page.getByRole('button',{name:'حفظ تكليف التسليم'})).toBeDisabled()
      await page.getByLabel('سبب التكليف أو سحبه').fill('تسليم هذا المصدر')
      await page.getByRole('button',{name:'حفظ تكليف التسليم'}).click()
      await expect.poll(()=>assigned).toBe(true)
      await page.goto(origin+'/lecturer');await page.getByRole('button',{name:'عرض تكليفات تسليم المواد'}).click()
      await expect(page.getByText('المصدر المحدد: كتاب محدد')).toBeVisible()
      await expect(page.getByRole('button',{name:'إتاحة للطلاب'})).toHaveCount(0)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
      const evidence=testInfo.outputPath('intake-'+width+'.png')
      await page.screenshot({path:evidence});await testInfo.attach('lecturer-intake-'+width,{path:evidence,contentType:'image/png'})
      await page.getByRole('button',{name:'تسليم المصدر للمراجعة'}).click()
      await expect(page.getByText('سُجل الاستلام للمراجعة. لم تُنشر المادة للطلاب.')).toBeVisible()
      await expect(page.getByText('لا توجد مواد مسندة تنتظر تسليمك.')).toBeVisible()
    }
    expect(errors).toEqual([])
  }finally{rmSync(dir,{recursive:true,force:true})}
})
