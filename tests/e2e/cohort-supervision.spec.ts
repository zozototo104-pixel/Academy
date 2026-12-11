import { expect,test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

test('isolated cohort supervisor workspace: assignment, scoped roster, lectures and revocation on mobile and laptop',async({page},info)=>{
  page.setDefaultTimeout(12000)
  const dir=mkdtempSync(join(process.cwd(),'.cohort-supervision-fixture-')),origin='http://supervision-fixture.test'
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  try{
    const entry=join(dir,'render.tsx'),bundle=join(dir,'render.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {ManageCohortSupervision,OwnCohortSupervision} from '@/components/aact/LearningCohortSupervisionWorkspace'
createRoot(document.getElementById('root')!).render(location.pathname==='/admin'?<ManageCohortSupervision programId="p" options={[{id:'s',name:'مشرف تجريبي'}]}/>:<OwnCohortSupervision/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+bundle])
    const require=createRequire(join(process.cwd(),'package.json')),tw=require('@tailwindcss/postcss')
    const cssFile=join(process.cwd(),'src/app/globals.css')
    const fixtureCss=readFileSync(cssFile,'utf8').replace('@import "tailwindcss";','@import "tailwindcss" source(none);')+'\n@source "../components/aact/LearningCohortSupervisionWorkspace.tsx";\n@source "../components/aact/CohortFinanceStatus.tsx";\n@source "../components/ui";'
    const css=(await require('postcss')([(tw.default??tw)({base:process.cwd()})]).process(fixtureCss,{from:cssFile})).css
    let assigned=false,rev=0
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url()),q=u.searchParams
      if(u.origin!==origin){errors.push('external request');return route.abort()}
      if(['/admin','/supervisor'].includes(u.pathname))return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root" class="p-3"></div><script type="module" src="/fixture.js"></script></html>'})
      if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(bundle,'utf8')})
      if(u.pathname==='/fixture.css')return route.fulfill({contentType:'text/css',body:css})
      if(u.pathname==='/favicon.ico')return route.fulfill({status:204})
      if(u.pathname==='/api/learning-cohorts/supervision'){
        if(route.request().method()==='PATCH'){
          expect(route.request().postDataJSON()).toEqual({programId:'p',cohortId:'c',supervisorId:assigned?null:'s',revision:rev,reason:'سبب تجريبي'})
          assigned=!assigned;rev++
          return route.fulfill({json:{revision:rev}})
        }
        if(q.has('programId'))return route.fulfill({json:{cohorts:[{id:'c',title:'دفعة مختارة',status:'COLLECTING',academicSupervision:rev?{revision:rev,supervisorId:assigned?'s':null,supervisor:assigned?{name:'مشرف تجريبي'}:null}:null}]}})
        if(q.has('cohortId')){
          expect(q.get('cohortId')).toBe('c');expect(assigned).toBe(true)
          if(q.get('view')==='lectures'){
            const cursor=q.get('cursor')
            expect(cursor===null||cursor==='older').toBe(true)
            return route.fulfill({json:{rows:[{id:cursor?'old':'recent',title:cursor?'لقاء أقدم':'لقاء الدفعة التجريبي',startsAt:'2026-12-04T13:00:00.000Z',endsAt:'2026-12-04T14:00:00.000Z',status:cursor?'CANCELLED':'ENDED',
              attendance:cursor?null:{eligible:6,present:2,absent:1,joined:1}}],next:cursor?null:'older'}})
          }
          return route.fulfill({json:{rows:[{id:q.get('roster')==='members'?'en':'ad',name:q.get('roster')==='members'?'طالب مسجل':'طالبة منتظرة'}],next:null}})
        }
        return route.fulfill({json:{cohorts:assigned?[{id:'c',title:'دفعة مختارة',plan:{program:{titleAr:'برنامج تجريبي'}}}]:[]}})
      }
      if(u.pathname==='/api/learning-cohorts/finance'){
        expect(q.get('cohortId')).toBe('c');expect(q.get('admissionId')).toBe('ad')
        return route.fulfill({json:{summary:{eligibility:'ELIGIBLE',grant:'FULL',installment:'NO_RECORD',applicationFee:'SETTLED',tuition:'WAIVED'}}})
      }
      errors.push(u.pathname);return route.abort()
    })
    for(const width of [320,390,1348]){
      assigned=false;rev=0
      await page.setViewportSize({width,height:850})
      const admin=async()=>{await page.goto(origin+'/admin');await page.getByRole('button',{name:'إدارة مشرفي الدفعات'}).click();await page.getByLabel('دفعة للتكليف').selectOption('c')}
      const supervisor=async()=>{await page.goto(origin+'/supervisor');await page.getByRole('button',{name:'عرض دفعاتي بصفة مشرف'}).click()}
      await admin();await page.getByLabel('مشرف الدفعة',{exact:true}).selectOption('s')
      const save=page.getByRole('button',{name:'حفظ تكليف مشرف الدفعة'})
      await expect(save).toBeDisabled();await page.getByLabel('سبب تغيير التكليف').fill('سبب تجريبي');await save.click()
      await expect(page.getByText('مشرف الدفعة الحالي: مشرف تجريبي')).toBeVisible()
      await supervisor();await page.getByLabel('دفعة للمتابعة').selectOption('c');await expect(page.getByText('طالب مسجل')).toBeVisible()
      await page.getByLabel('عرض الدفعة').selectOption('waiting');await expect(page.getByText('طالب مسجل')).toHaveCount(0)
      await expect(page.getByText('طالبة منتظرة')).toBeVisible()
      await page.getByRole('button',{name:'عرض الحالة المالية'}).click()
      await expect(page.getByText('مؤهل ماليًا',{exact:true})).toBeVisible()
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
      const evidence=info.outputPath('cohort-supervision-'+width+'.png')
      await page.screenshot({path:evidence})
      await info.attach('isolated-scoped-supervision-'+width,{path:evidence,contentType:'image/png'})
      await page.getByLabel('عرض الدفعة').selectOption('lectures')
      const lecture=page.getByRole('article').filter({hasText:'لقاء الدفعة التجريبي'})
      await expect(lecture).toBeVisible()
      await expect(lecture.getByText('حضور مؤكد',{exact:true})).toBeVisible()
      await expect(lecture.locator('dt').filter({hasText:'حضور مؤكد'}).locator('..').locator('dd')).toHaveText('2')
      await expect(lecture.getByText('غياب مؤكد',{exact:true})).toBeVisible()
      await expect(lecture.getByRole('link')).toHaveCount(0)
      await expect(lecture.locator('time')).toHaveCount(2)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
      const lectureEvidence=info.outputPath('cohort-supervision-lectures-'+width+'.png')
      await page.screenshot({path:lectureEvidence})
      await info.attach('isolated-scoped-lectures-'+width,{path:lectureEvidence,contentType:'image/png'})
      await page.getByRole('button',{name:'لقاءات أقدم'}).click()
      await expect(page.getByText('لقاء أقدم',{exact:true})).toBeVisible()
      await expect(lecture).toHaveCount(0)
      await expect(page.getByText('حضور مؤكد',{exact:true})).toHaveCount(0)
      await page.getByRole('button',{name:'لقاءات أحدث'}).click()
      await expect(lecture).toBeVisible()
      await admin();await page.getByLabel('مشرف الدفعة',{exact:true}).selectOption('')
      await page.getByLabel('سبب تغيير التكليف').fill('سبب تجريبي')
      await page.getByRole('button',{name:'إلغاء تكليف مشرف الدفعة'}).click()
      await expect(page.getByText('مشرف الدفعة الحالي: غير معيّن')).toBeVisible()
      await supervisor();await expect(page.getByText('لا يوجد تكليف مستقل لدفعة.')).toBeVisible()
      await expect(page.getByLabel('دفعة للمتابعة')).toHaveCount(0)
    }
    expect(errors).toEqual([])
  }finally{rmSync(dir,{recursive:true,force:true})}
})


test('isolated cohort supervisor workspace distinguishes pending, archived and unknown reopen status',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.reopen-state-fixture-'))
  const origin='http://supervision-reopen.test'
  try{
    const entry=join(dir,'render.tsx'),bundle=join(dir,'render.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {SupervisorGradeReviewTab} from '@/components/aact/SupervisorGradeReviewTab'
createRoot(document.getElementById('root')!).render(<SupervisorGradeReviewTab/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+bundle])
    const sample={programTitle:'البرنامج التجريبي',semester:1,reason:'سبب تجريبي',
      createdAt:'2026-12-03T00:00:00Z',decisionDeadline:'2026-12-10T00:00:00Z'}
    const appeals=[
      {...sample,id:'pending',studentName:'طالب المراجعة',status:'PENDING'},
      {...sample,id:'archived',studentName:'طالب الأرشيف',status:'ARCHIVED',decidedAt:'2026-12-04T00:00:00Z'},
      {...sample,id:'legacy',studentName:'طالب الحالة القديمة',status:'OPEN'},
    ]
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html lang="ar" dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/fixture.js"></script></html>'})
      if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(bundle,'utf8')})
      if(u.pathname==='/api/supervisor/appeals')return route.fulfill({json:{appeals:u.searchParams.get('view')==='reopen'?appeals:[]}})
      if(u.pathname==='/api/supervisor/grade-review')return route.fulfill({json:{attempts:[]}})
      return route.abort()
    })
    await page.setViewportSize({width:390,height:800})
    await page.goto(origin)
    const card=(name:string)=>page.getByRole('article').filter({hasText:name})
    await expect(card('طالب المراجعة').getByText('بانتظار قرار الإدارة')).toBeVisible()
    await expect(card('طالب المراجعة').getByText(/مهلة قرار الإدارة/)).toBeVisible()
    await expect(card('طالب الأرشيف').getByText('مؤرشف')).toBeVisible()
    await expect(card('طالب الأرشيف').getByText(/صدر القرار/)).toBeVisible()
    await expect(card('طالب الحالة القديمة').getByText('حالة غير معروفة')).toBeVisible()
    await expect(card('طالب الحالة القديمة').getByText('لا يوجد قرار مسجل')).toBeVisible()
    await expect(card('طالب الحالة القديمة').getByText(/مؤرشف|صدر القرار/)).toHaveCount(0)
    await expect(page.getByRole('article').getByRole('button')).toHaveCount(0)
  }finally{
    rmSync(dir,{recursive:true,force:true})
  }
})
