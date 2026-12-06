import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

test('isolated flexible learning workspaces: supervisor proposes a cohort lecturer and administration decides',async({page},testInfo)=>{
  page.setDefaultTimeout(15_000)
  const dir=mkdtempSync(join(process.cwd(),'.lecturer-browser-'))
  try{
    const origin='http://cohort-lecturer.test'
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {CohortLecturerAssignments} from '@/components/aact/CohortLecturersWorkspace'
createRoot(document.getElementById('root')!).render(<CohortLecturerAssignments programId="p" admin={location.pathname==='/admin'}/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const requireModule=createRequire(join(process.cwd(),'package.json')),tailwind=requireModule('@tailwindcss/postcss')
    const cssPath=join(process.cwd(),'src/app/globals.css')
    const css=(await requireModule('postcss')([(tailwind.default??tailwind)({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
    const js=readFileSync(output,'utf8'),errors:string[]=[]
    let status:'APPROVED'|'PENDING'|null=null
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url())
      if(u.origin===origin){
        if(u.pathname==='/fixture.css')return r.fulfill({contentType:'text/css',body:css})
        if(u.pathname==='/fixture.js')return r.fulfill({contentType:'application/javascript',body:js})
        if(u.pathname==='/supervisor'||u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>'})
        if(u.pathname==='/api/learning-lecturers/cohorts'){
          if(r.request().method()==='GET'){
            expect(u.searchParams.get('programId')).toBe('p')
            return r.fulfill({json:{approvedPlan:true,planRevision:4,candidates:[{id:'l',name:'محاضر اختبار'}],cohorts:[{id:'c',title:'دفعة اختبار',status:'COLLECTING',revision:2,planRevision:4,pendingAmendment:status==='PENDING',lecturerAssignments:status==='APPROVED'?[{lecturerId:'l',active:true,revision:1,lecturer:{name:'محاضر اختبار',role:'SUPERVISOR',status:'ACTIVE'}}]:[],lecturerProposals:status?[{id:'a',lecturerName:'محاضر اختبار',reason:'مناسب للمادة',proposedByName:'المشرف',status,decidedByName:status==='APPROVED'?'الإدارة':null,decisionReason:status==='APPROVED'?'تم التحقق':null,basePlanRevision:4,baseCohortRevision:2}]:[]}]}})
          }
          expect(r.request().method()).toBe('POST')
          const shared={programId:'p',cohortId:'c',cohortRevision:2,planRevision:4}
          if(!status){expect(r.request().postDataJSON()).toEqual({...shared,action:'propose',lecturerId:'l',reason:'مناسب للمادة'});status='PENDING'}
          else{expect(status).toBe('PENDING');expect(r.request().postDataJSON()).toEqual({...shared,action:'decide',proposalId:'a',decision:'APPROVED',reason:'تم التحقق'});status='APPROVED'}
          return r.fulfill({json:{proposalId:'a'}})
        }
        if(u.pathname==='/favicon.ico')return r.fulfill({status:204})
      }
      errors.push(u.pathname);return r.abort()
    })
    for(const width of [390,1348]){
      status=null
      await page.setViewportSize({width,height:850})
      for(const role of ['supervisor','admin']){
        await page.goto(origin+'/'+role)
        await page.getByRole('button',{name:'عرض تكليفات الدفعات'}).click()
        await page.getByLabel('الدفعة',{exact:true}).selectOption('c')
        if(role==='supervisor'){
          await expect(page.getByRole('button',{name:'تعيين للدفعة',exact:true})).toHaveCount(0)
          await page.getByLabel('المحاضر',{exact:true}).selectOption('l')
          await page.getByLabel('سبب اقتراح المحاضر').fill('مناسب للمادة')
          await page.getByRole('button',{name:'اقتراح المحاضر للإدارة'}).click()
          await expect(page.getByText('اقتراح تكليف محاضر اختبار · بانتظار الإدارة')).toBeVisible()
          await expect(page.getByText('لا يوجد محاضر مكلّف بالدفعة.')).toBeVisible()
        }else{
          await page.getByLabel('سبب التعيين أو الإلغاء أو القرار').fill('تم التحقق')
          await page.getByRole('button',{name:'اعتماد المحاضر'}).click()
          await expect(page.getByText('اقتراح تكليف محاضر اختبار · معتمد')).toBeVisible()
          await expect(page.getByText('قرار الإدارة: تم التحقق')).toBeVisible()
          await expect(page.getByText('محاضر اختبار · مكلّف')).toBeVisible()
        }
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
        const evidence=testInfo.outputPath('cohort-lecturer-'+role+'-'+width+'.png')
        await page.screenshot({path:evidence})
        await testInfo.attach('cohort-lecturer-'+role+'-'+width,{path:evidence,contentType:'image/png'})
      }
    }
    expect(errors).toEqual([])
  }finally{rmSync(dir,{recursive:true,force:true})}
})
