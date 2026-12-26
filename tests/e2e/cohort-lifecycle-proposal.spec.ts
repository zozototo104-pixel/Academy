import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'

test('isolated flexible learning workspaces: supervisor requests an operational decision before launch',async({page},testInfo)=>{
  const dir=mkdtempSync(join(process.cwd(),'.lifecycle-browser-'))
  try {
    const origin='http://cohort-lifecycle.test'
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {LearningCohortsWorkspace} from '@/components/aact/LearningCohortsWorkspace'
createRoot(document.getElementById('root')!).render(<LearningCohortsWorkspace programId="p" planApproved admin={location.pathname==='/admin'}/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const requireModule=createRequire(join(process.cwd(),'package.json')),tailwind=requireModule('@tailwindcss/postcss')
    const cssPath=join(process.cwd(),'src/app/globals.css')
    const css=(await requireModule('postcss')([(tailwind.default??tailwind)({base:process.cwd()})]).process(readFileSync(cssPath,'utf8'),{from:cssPath})).css
    const js=readFileSync(output,'utf8'),errors:string[]=[]
    let proposal:'PENDING'|'APPROVED'|null=null
    let directCancel=false
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async r=>{
      const u=new URL(r.request().url())
      if(u.origin===origin){
        if(u.pathname==='/fixture.css')return r.fulfill({contentType:'text/css',body:css})
        if(u.pathname==='/fixture.js')return r.fulfill({contentType:'application/javascript',body:js})
        if(u.pathname==='/supervisor'||u.pathname==='/admin')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>'})
        if(u.pathname==='/api/learning-cohorts'){
          if(r.request().method()==='GET'){
            expect(u.searchParams.get('programId')).toBe('p')
            const revision=directCancel?4:proposal==='APPROVED'?3:2
            return r.fulfill({json:{cohorts:[{id:'c',title:'دفعة اختبار',revision,planRevision:4,status:directCancel?'CANCELLED':proposal==='APPROVED'?'COLLECTING':'SCHEDULE_APPROVED',startPolicy:'MINIMUM',minimumStudents:1,maximumStudents:10,scheduledStartAt:proposal==='APPROVED'?null:'2030-01-01T10:00:00.000Z',plannedStartAt:null,activatedAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[],amendments:proposal?[{id:'a',status:proposal,lifecycleChange:'POSTPONE',reason:'القاعة غير جاهزة',proposedByName:'المشرف',createdAt:'2026-12-01T10:00:00.000Z',decidedAt:proposal==='APPROVED'?'2026-12-02T10:00:00.000Z':null,decisionReason:proposal==='APPROVED'?'تأكدنا من الجاهزية':null,decidedByName:'الإدارة',basePlanRevision:4,baseCohortRevision:2}]:[]}]}})
          }
          expect(r.request().method()).toBe('PATCH')
          const data=r.request().postDataJSON()
          if(!proposal){
            expect(data).toEqual({cohortId:'c',revision:2,action:'proposeLifecycle',change:'POSTPONE',reason:'القاعة غير جاهزة'})
            proposal='PENDING'
          }else if(proposal==='PENDING'){
            expect(data).toEqual({cohortId:'c',revision:2,action:'decideAmendment',amendmentId:'a',decision:'APPROVED',reason:'تأكدنا من الجاهزية'})
            proposal='APPROVED'
          }else{
            expect(data).toEqual({cohortId:'c',revision:3,action:'cancel',reason:'تعذر تجهيز الدفعة'})
            directCancel=true
          }
          return r.fulfill({json:{ok:true}})
        }
        if(u.pathname==='/api/learning-cohorts/pre-cohort-refunds')return r.fulfill({json:{waitingCandidates:[],refundRequests:[]}})
        if(u.pathname==='/favicon.ico')return r.fulfill({status:204})
      }
      errors.push(u.pathname);return r.abort()
    })
    for(const width of [320,390,1348]){
      proposal=null
      directCancel=false
      await page.setViewportSize({width,height:850})
      await page.goto(origin+'/supervisor')
      const heading=page.getByText('اقتراحات إدارة الدفعة',{exact:false})
      await heading.click()
      const submit=page.getByRole('button',{name:'إرسال طلب التأجيل أو الإلغاء'})
      await expect(submit).toBeDisabled()
      await page.getByLabel('إجراء مقترح للدفعة').selectOption('POSTPONE')
      await page.getByLabel('سبب اقتراح التأجيل أو الإلغاء').fill('القاعة غير جاهزة')
      await submit.click()
      await expect(page.getByText('موعد معتمد (تنظيميًا)',{exact:true})).toBeVisible()
      await heading.click()
      await expect(page.getByText('الإجراء المقترح: تأجيل الدفعة')).toBeVisible()
      await expect(page.getByRole('button',{name:'اعتماد التعديل'})).toHaveCount(0)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
      await page.goto(origin+'/admin')
      await heading.click()
      const accept=page.getByRole('button',{name:'اعتماد التعديل'})
      await expect(accept).toBeDisabled()
      await page.getByLabel('سبب القرار').fill('تأكدنا من الجاهزية')
      await accept.click()
      await expect(page.getByText('تجميع الطلاب',{exact:true})).toBeVisible()
      await heading.click()
      await expect(page.getByText(/قرار الإدارة في.*تأكدنا من الجاهزية/)).toBeVisible()
      await page.getByRole('button',{name:'إلغاء الدفعة',exact:true}).click()
      const confirm=page.getByRole('button',{name:'تأكيد إلغاء الدفعة'})
      await expect(confirm).toBeDisabled()
      await page.getByLabel('سبب الإلغاء').fill('تعذر تجهيز الدفعة')
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
      await confirm.click()
      await expect(page.getByText('ملغاة',{exact:true})).toBeVisible()
    }
    expect(errors).toEqual([])
  }finally{rmSync(dir,{recursive:true,force:true})}
})


test('isolated flexible learning workspaces send an admission ID rather than the displayed waiting student name',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.cohort-waiting-id-'))
  const origin='http://cohort-waiting-id.test'
  const requests:unknown[]=[]
  let linked=false
  const label='طالب تجريبي بنفس الاسم'
  try {
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {LearningCohortsWorkspace} from '@/components/aact/LearningCohortsWorkspace'
createRoot(document.getElementById('root')!).render(<LearningCohortsWorkspace programId="qp" admin planApproved/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const script=readFileSync(output,'utf8')
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/fixture.js"></script></html>'})
      if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:script})
      if(u.pathname==='/api/learning-cohorts/pre-cohort-refunds')return route.fulfill({json:{waitingCandidates:[],refundRequests:[]}})
      if(u.pathname!=='/api/learning-cohorts')return route.abort()
      if(route.request().method()==='PATCH'){
        requests.push(route.request().postDataJSON())
        if(requests.length===1)return route.fulfill({status:409,json:{error:'تسجيل الانتظار غير مؤهل أو مرتبط بدفعة أخرى'}})
        linked=true
        return route.fulfill({json:{ok:true}})
      }
      return route.fulfill({json:{
        deferredEnrollmentEnabled:true,
        waitingCandidates:[{admissionId:'pending-a',name:label},...(linked?[]:[{admissionId:'pending-b',name:label}])],
        cohorts:[{id:'cohort-qa',title:'دفعة انتظار الاختبار',revision:linked?5:4,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:null,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,activatedAt:null,stalePlan:false,eligibleCount:0,members:[],
          waiting:linked?[{admissionId:'pending-b',name:label,eligible:true}]:[]}],
      }})
    })
    await page.setViewportSize({width:390,height:800})
    await page.goto(origin)
    const select=page.getByLabel('إضافة طالب من قائمة الانتظار')
    await expect(select.locator('option').filter({hasText:label})).toHaveCount(2)
    await expect(select.locator('option').filter({hasText:label}).nth(1)).toHaveAttribute('value','pending-b')
    await select.selectOption('pending-b')
    const add=page.getByRole('button',{name:'إضافة للدفعة',exact:true})
    await add.click()
    await expect(page.getByRole('alert')).toHaveText('تسجيل الانتظار غير مؤهل أو مرتبط بدفعة أخرى')
    const payload={cohortId:'cohort-qa',revision:4,action:'addWaiting',admissionId:'pending-b'}
    expect(requests).toEqual([payload])
    await expect(page.getByText('انتظار بدء الدراسة',{exact:false})).toHaveCount(0)
    await add.click()
    await expect(page.getByText(label+' — انتظار بدء الدراسة',{exact:true})).toBeVisible()
    expect(requests).toEqual([payload,payload])
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('isolated flexible learning workspaces: complete question evidence opens on demand without clipping', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.question-evidence-browser-'))
  const origin = 'http://question-evidence.test'
  let loads = 0
  const fullEvidence = 'دليل تجريبي طويل. '.repeat(24) + 'نهاية الدليل الكاملة.'
  const verifierReason = 'سبب التحقق. '.repeat(32) + 'نهاية السبب الكاملة.'
  const consoleErrors: string[] = []
  page.on('pageerror', error => consoleErrors.push(error.message))
  try {
    const entry = join(dir, 'fixture.tsx'), output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {QuestionBankEvidenceDetails} from '@/components/aact/QuestionBankEvidenceDetails'
createRoot(document.getElementById('root')!).render(<QuestionBankEvidenceDetails questionId="fixture"/>)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    const requireModule = createRequire(join(process.cwd(), 'package.json'))
    const tailwind = requireModule('@tailwindcss/postcss')
    const cssPath = join(process.cwd(), 'src/app/globals.css')
    const css = (await requireModule('postcss')([(tailwind.default ?? tailwind)({ base: process.cwd() })]).process(readFileSync(cssPath, 'utf8'), { from: cssPath })).css
    const script = readFileSync(output, 'utf8')
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>' })
      if (url.pathname === '/fixture.css') return route.fulfill({ contentType: 'text/css', body: css })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: script })
      if (url.pathname === '/api/admin/question-bank/fixture') {
        expect(route.request().method()).toBe('GET')
        loads++
        if (loads === 1) return route.fulfill({ status: 503, json: { error: 'Fixture retry' } })
        return route.fulfill({ json: {
          item: { id: 'fixture', linkedBookTitle: 'مرجع الاختبار', sourceEvidence: fullEvidence,
            programExamCognitiveSkillAllowed: false, verification: { model: 'fixture-verifier', verifiedAt: '2026-12-06T16:15:00Z', reason: verifierReason } },
        } })
      }
      return route.fulfill({ status: 204 })
    })
    for (const width of [320, 400, 1348]) {
      const priorLoads = loads
      await page.setViewportSize({ width, height: 800 })
      await page.goto(origin)
      const open = page.getByRole('button', { name: 'عرض الدليل الكامل والتحقق' })
      await expect(open).toBeVisible()
      expect(loads).toBe(priorLoads)
      await open.click()
      if (width === 320) {
        await expect(page.getByRole('alert')).toContainText('تعذر تحميل تفاصيل الدليل')
        await open.click()
      }
      await expect(page.getByText(fullEvidence, { exact: false })).toBeVisible()
      await expect(page.getByText(verifierReason, { exact: false })).toBeVisible()
      await expect(page.getByText('مرجع الاختبار', { exact: false })).toBeVisible()
      await expect(page.getByText(/لا تدخل في اختيار أسئلة امتحان البرنامج/)).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await page.getByRole('button', { name: 'إخفاء تفاصيل الدليل' }).click()
      await expect(page.getByText('نهاية الدليل الكاملة.', { exact: false })).toHaveCount(0)
    }
    expect(loads).toBe(4)
    expect(consoleErrors).toEqual([])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})


test('isolated flexible learning workspaces: pre-cohort refund reads back uncertain writes and hides rows on access loss',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.cohort-refund-refresh-'))
  const origin='http://cohort-refund-ui.test'
  let readMode:'deny'|'allow'|'unavailable'='deny'
  let writeMode:'conflict'|'unknown'|'saved'|'settleConflict'|'deny'='conflict'
  let refundState:'REQUESTED'|'APPROVED'|null=null
  let reads=0
  const writes:unknown[]=[]
  try {
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {PreCohortRefundsPanel} from '@/components/aact/LearningCohortsWorkspace'
createRoot(document.getElementById('root')!).render(<PreCohortRefundsPanel programId="qa"/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const script=readFileSync(output,'utf8')
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/fixture.js"></script></html>'})
      if(url.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:script})
      if(url.pathname==='/favicon.ico')return route.fulfill({status:204})
      if(url.pathname!=='/api/learning-cohorts/pre-cohort-refunds')return route.abort()
      if(route.request().method()==='POST'){
        writes.push(route.request().postDataJSON())
        if(writeMode==='conflict')return route.fulfill({status:409,json:{error:'تعارض مؤقت'}})
        if(writeMode==='unknown')return route.abort('failed')
        if(writeMode==='settleConflict'){refundState='APPROVED';return route.fulfill({status:409,json:{error:'سبق اعتماد الطلب'}})}
        if(writeMode==='deny')return route.fulfill({status:403,json:{error:'انتهت الصلاحية'}})
        readMode='unavailable'
        return route.fulfill({status:201,json:{refund:{dueCents:0,currency:'USD'}}})
      }
      reads++
      if(readMode==='deny')return route.fulfill({status:403,json:{error:'انتهت الصلاحية'}})
      if(readMode==='unavailable')return route.fulfill({status:500,json:{error:'تعذرت القراءة'}})
      expect(url.searchParams.get('programId')).toBe('qa')
      return route.fulfill({json:{waitingCandidates:[{admissionId:'qa-registrant',studentName:'طالب اختبار',reference:'QA',status:'AWAITING_TUITION',refundableCents:0,currency:'USD',canRequestRefund:true,hasPaidRefund:false,refundBlocked:false}],refundRequests:refundState?[{id:'qa-refund',admissionId:'qa-registrant',studentName:'طالب طلب تسوية',admissionReference:'QA',dueCents:0,currency:'USD',dueBy:null,status:refundState,reason:'سبب طلب',createdAt:'2026-12-24T00:00:00Z'}]:[]}})
    })
    await page.setViewportSize({width:390,height:800})
    await page.goto(origin)
    const alert=page.getByRole('alert')
    await expect(alert).toHaveText('انتهت الصلاحية')
    expect(reads).toBe(1)
    const refresh=page.getByRole('button',{name:'تحديث',exact:true})
    readMode='allow';await refresh.click()
    const candidate=page.getByLabel('طالب انتظار قبل الدفعة')
    await candidate.selectOption('qa-registrant')
    const reason=page.getByPlaceholder('سبب طلب الاسترداد قبل الدفعة')
    await reason.fill('سبب اختبار')
    const submit=page.getByRole('button',{name:'تسجيل طلب استرداد',exact:true})
    await submit.click()
    await expect(alert).toHaveText('تعارض مؤقت')
    expect(reads).toBe(3)
    expect(writes).toHaveLength(1)
    await expect(reason).toHaveValue('سبب اختبار')
    await expect(submit).toBeEnabled()
    writeMode='unknown';await submit.click()
    await expect(alert).toContainText('تعذر تأكيد نتيجة العملية')
    expect(reads).toBe(4);expect(writes).toHaveLength(2)
    await expect(page.getByRole('status')).toHaveCount(0)
    writeMode='saved';await submit.click()
    await expect(page.getByRole('status')).toContainText('تم تسجيل طلب استرداد')
    await expect(alert).toContainText('تعذر تحديث السجل')
    await expect(submit).toBeDisabled()
    expect(writes).toHaveLength(3)
    expect(writes).toEqual(Array(3).fill({action:'refund',programId:'qa',admissionId:'qa-registrant',reason:'سبب اختبار'}))
    readMode='deny';await refresh.click()
    await expect(alert).toHaveText('انتهت الصلاحية')
    await expect(page.getByRole('option',{name:/طالب اختبار/})).toHaveCount(0)
    await expect(page.getByRole('status')).toHaveCount(0)
    // A settlement conflict refreshes the official status, not another write.
    refundState='REQUESTED';readMode='allow'
    await refresh.click()
    await expect(page.getByText('مسجّل بانتظار التسوية',{exact:true})).toBeVisible()
    await page.getByRole('button',{name:'اعتماد',exact:true}).click()
    await page.getByPlaceholder('سبب القرار').fill('سبب الاعتماد')
    writeMode='settleConflict'
    await page.getByRole('button',{name:'حفظ القرار',exact:true}).click()
    await expect(alert).toHaveText('سبق اعتماد الطلب')
    await expect(page.getByText('معتمد للتسوية',{exact:true})).toBeVisible()
    await expect(page.getByRole('button',{name:'حفظ القرار',exact:true})).toHaveCount(0)
    expect(writes).toHaveLength(4)
    expect(writes[3]).toEqual({action:'settleRefund',programId:'qa',refundId:'qa-refund',decision:'APPROVED',reason:'سبب الاعتماد'})
    await page.getByRole('button',{name:'توثيق الصرف (PAID)',exact:true}).click()
    await page.getByPlaceholder('سبب القرار').fill('سبب التوثيق')
    await page.getByPlaceholder('مرجع الصرف الفعلي (مطلوب)').fill('QA-REF')
    writeMode='deny'
    const beforeDenied=reads
    await page.getByRole('button',{name:'حفظ القرار',exact:true}).click()
    await expect(alert).toHaveText('انتهت الصلاحية')
    await expect(page.getByText('طالب طلب تسوية',{exact:false})).toHaveCount(0)
    expect(reads).toBe(beforeDenied);expect(writes).toHaveLength(5)
    expect(writes[4]).toEqual({action:'settleRefund',programId:'qa',refundId:'qa-refund',decision:'PAID',reason:'سبب التوثيق',payoutReference:'QA-REF',paidCents:0,currency:'USD'})
  }finally{rmSync(dir,{recursive:true,force:true})}
})
