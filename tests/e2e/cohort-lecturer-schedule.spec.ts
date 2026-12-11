import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

test('isolated lecturer workspace opens nearest and historical sessions across pages in Arabic',async({page},testInfo)=>{
  page.setDefaultTimeout(15_000)
  const dir=mkdtempSync(join(process.cwd(),'.lecturer-schedule-browser-'))
  const origin='http://cohort-lecturer-schedule.test'
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  try{
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {OwnCohortLectures} from '@/components/aact/CohortLecturersWorkspace'
createRoot(document.getElementById('root')!).render(<OwnCohortLectures/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const requireModule=createRequire(join(process.cwd(),'package.json')),tailwind=requireModule('@tailwindcss/postcss')
    const cssPath=join(process.cwd(),'src/app/globals.css')
    const css=(await requireModule('postcss')([(tailwind.default??tailwind)({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
    const row=(id:string,title:string,status:string)=>({id,title,status,startsAt:'2026-12-15T09:00:00.000Z',endsAt:'2026-12-15T10:00:00.000Z'})
    const pages=new Map<string,{sessions:ReturnType<typeof row>[];next:string|null}>([
      ['one:upcoming:',{sessions:[row('nearest','أقرب لقاء','SCHEDULED')],next:'future-page'}],
      ['one:upcoming:future-page',{sessions:[row('deferred','لقاء بموعد سابق','RESCHEDULED')],next:null}],
      ['one:history:',{sessions:[row('recent','لقاء سابق','ENDED')],next:'past-page'}],
      ['one:history:past-page',{sessions:[row('archived','أقدم لقاء','ENDED')],next:null}],
      ['two:upcoming:',{sessions:[row('other','لقاء الدفعة الثانية','LIVE')],next:null}],
    ])
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin){
        if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>'})
        if(url.pathname==='/fixture.css')return route.fulfill({contentType:'text/css',body:css})
        if(url.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(output,'utf8')})
        if(url.pathname==='/favicon.ico')return route.fulfill({status:204})
        if(url.pathname==='/api/learning-lecturers/cohorts'){
          const cohort=url.searchParams.get('cohortId'),view=url.searchParams.get('view'),after=url.searchParams.get('after')??''
          if(!cohort)return route.fulfill({json:{own:[{id:'one',title:'الأولى',program:'برنامج'},{id:'two',title:'الثانية',program:'برنامج'}]}})
          if(cohort==='one'&&url.searchParams.get('sessionId')==='archived'&&!view&&!after)
            return route.fulfill({json:{session:{id:'archived',title:'أقدم لقاء'},students:[{name:'طالب تجريبي',status:'PRESENT'}]}})
          const data=pages.get([cohort,view,after].join(':'))
          if(data)return route.fulfill({json:data})
        }
      }
      errors.push(url.pathname+url.search)
      return route.abort()
    })
    for(const width of [320,390,1348]){
      await page.setViewportSize({width,height:850})
      await page.goto(origin)
      await page.getByRole('button',{name:'عرض تكليفاتي في الدفعات'}).click()
      const picker=page.getByLabel('الدفعة المكلف بها')
      await picker.selectOption('one')
      const upcoming=page.getByRole('button',{name:'اللقاءات القادمة'})
      const history=page.getByRole('button',{name:'سجل اللقاءات'})
      const more=page.getByRole('button',{name:'عرض المزيد من اللقاءات'})
      await expect(upcoming).toHaveAttribute('aria-pressed','true')
      await expect(page.getByText(/أقرب لقاء.*مجدول/)).toBeVisible()
      await more.click()
      await expect(page.getByText(/لقاء بموعد سابق.*مؤجل/)).toBeVisible()
      await expect(page.getByText(/أقرب لقاء.*مجدول/)).toBeVisible()
      await expect(more).toHaveCount(0)
      await history.click()
      await expect(history).toHaveAttribute('aria-pressed','true')
      await expect(page.getByText(/لقاء سابق.*انتهى/)).toBeVisible()
      await expect(page.getByText(/أقرب لقاء/)).toHaveCount(0)
      await more.click()
      const archived=page.getByRole('listitem').filter({hasText:'أقدم لقاء'})
      await expect(archived).toBeVisible()
      await archived.getByRole('button',{name:'عرض الحضور'}).click()
      await expect(page.getByText('طالب تجريبي · حاضر')).toBeVisible()
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
      const proof=testInfo.outputPath('lecturer-schedule-'+width+'.png')
      await page.screenshot({path:proof})
      await testInfo.attach('lecturer-schedule-'+width,{path:proof,contentType:'image/png'})
      await picker.selectOption('two')
      await expect(upcoming).toHaveAttribute('aria-pressed','true')
      await expect(page.getByText(/لقاء الدفعة الثانية.*مباشر/)).toBeVisible()
      await expect(page.getByText(/أقدم لقاء|طالب تجريبي/)).toHaveCount(0)
      await expect(more).toHaveCount(0)
    }
    expect(errors).toEqual([])
  }finally{rmSync(dir,{recursive:true,force:true})}
})
