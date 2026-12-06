import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

test('isolated flexible learning workspaces show the application invoice and distinguish a reserved seat from active study', async ({page}) => {
  const dir = mkdtempSync(join(process.cwd(), '.admission-tracking-'))
  const origin = 'http://admission-tracking.test'
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'QA',email:'qa@example.test'}})
createRoot(document.getElementById('root')).render(<ApplyView />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+output])
    const script = readFileSync(output, 'utf8')
    const base = {id:'a', reference:'QA', fullName:'QA', program:'QA', isStudyProgram:true}
    const fee = {invoiceNo:'QA-F', purpose:'APPLICATION_FEE', amount:17, status:'UNPAID', description:'رسوم طلب الاختبار'}
    const grant = {invoiceNo:'QA-G', purpose:'TUITION', amount:0, status:'WAIVED', description:'منحة الاختبار'}
    const pending = {...base, status:'AWAITING_FEE', payments:[fee]}
    const reserved = {...base, status:'AWAITING_TUITION', statusLabel:'مقعد انتظار — بانتظار إطلاق الدفعة', cohortRegistration:'RESERVED', payments:[grant], tuitionPlan:{totalTuition:350,paidTuition:350,remainingTuition:0}}
    let application: typeof pending | typeof reserved = pending
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:'<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>'})
      if (url.pathname === '/app.js') return route.fulfill({contentType:'text/javascript',body:script})
      if (url.pathname === '/api/admissions') return route.fulfill({json:{applications:[application]}})
      if (url.pathname === '/api/settings') return route.fulfill({json:{values:{FEE_APPLICATION:'30'}}})
      if (url.pathname === '/api/programs') return route.fulfill({json:{programs:[]}})
      return route.abort()
    })
    await page.goto(origin)
    await expect(page.getByRole('heading', {name:'تم استلام طلبك — بانتظار سداد رسوم التقديم (17$)'})).toBeVisible()
    application = reserved
    await page.reload()
    await expect(page.getByRole('heading', {name:'حُجز لك مقعد انتظار'})).toBeVisible()
    await expect(page.getByText('معفاة', {exact:true})).toBeVisible()
    await expect(page.getByRole('button', {name:/ادفع|إدارة التقسيط/})).toHaveCount(0)
    await expect(page.getByText(/وفتح البرنامج والكتب والاختبارات/)).toHaveCount(0)
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})
