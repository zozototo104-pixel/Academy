import { expect, test, type Page } from '@playwright/test'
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
    const reservedWithSupervisorStatus = {...reserved, status:'SUPERVISOR_ASSIGNED'}
    const activated = {...reservedWithSupervisorStatus, statusLabel:'تم تعيين مشرف', cohortRegistration:null}
    const onHold = {...base, status:'AWAITING_TUITION', statusLabel:'بانتظار مراجعة التسجيل المؤجل',
      cohortRegistration:'PLAN_DISABLED', nextAction:'راجع الإدارة قبل دفع أي مبلغ إضافي.',
      payments:[{...grant, status:'UNPAID', amount:350}],
    }
    let application: typeof pending | typeof reserved | typeof activated | typeof onHold = pending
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
    application = onHold
    await page.reload()
    await expect(page.getByRole('heading', {name:'بانتظار مراجعة التسجيل المؤجل'})).toBeVisible()
    await expect(page.getByText('راجع الإدارة قبل دفع أي مبلغ إضافي.')).toBeVisible()
    await expect(page.getByRole('button', {name:/ادفع|إدارة التقسيط/})).toHaveCount(0)
    await expect(page.getByText(/وفتح البرنامج والكتب والاختبارات/)).toHaveCount(0)
    application = reservedWithSupervisorStatus
    await page.reload()
    await expect(page.getByRole('heading', {name:'حُجز لك مقعد انتظار'})).toBeVisible()
    await expect(page.getByText('مقعد انتظار — بانتظار إطلاق الدفعة', {exact:true})).toBeVisible()
    await expect(page.getByText(/تم استكمال التسجيل|تم تفعيل قيدك الدراسي/)).toHaveCount(0)
    await expect(page.getByRole('button', {name:'دخول بوابة الطالب'})).toHaveCount(0)
    application = activated
    await page.reload()
    await expect(page.getByRole('heading', {name:'تم تفعيل قيدك الدراسي'})).toBeVisible()
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})


test('isolated flexible learning workspaces keep waiting request retry keys scoped to the form payload', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.waiting-request-'))
  // Loopback is a secure context for the real form's crypto.randomUUID.
  const origin = 'http://localhost:8123'
  const posts: { admissionId: string; kind: string; reason: string; requestKey: string; destinationProgramName?: string }[] = []
  let saved: { id: string; kind: string; status: string; createdAt: string; destinationProgramName: string } | null = null
  let releaseFirst!: () => void
  const firstInFlight = new Promise<void>(resolve => { releaseFirst = resolve })
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {StudentLearningWaitingRequests} from '@/components/aact/StudentLearningWaitingRequests'
createRoot(document.getElementById('root')).render(<StudentLearningWaitingRequests admissionId="admission-qa" />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+output])
    const script = readFileSync(output, 'utf8')
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (url.pathname !== '/api/my/learning-waiting-requests') return route.abort()
      if (route.request().method() === 'GET') return route.fulfill({ json: { requests: saved ? [saved] : [] } })
      const payload = route.request().postDataJSON()
      const position = posts.push(payload)
      if (position === 1) await firstInFlight
      if (position < 3 || position === 4 || position === 5) return route.fulfill({ status: 503, json: { error: 'فشل تجريبي' } })
      if (payload.kind === 'TRANSFER_PROGRAM') {
        saved = { id: 'transfer-qa', kind: payload.kind, status: 'SUBMITTED', createdAt: '2026-12-06T10:00:00Z',
          destinationProgramName: payload.destinationProgramName }
        return route.fulfill({ status: 201, json: { request: saved } })
      }
      return route.fulfill({ status: 201, json: { request: {
        id: 'waiting-qa', kind: payload.kind, status: 'SUBMITTED', createdAt: '2026-12-06T09:00:00Z',
      } } })
    })
    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto(origin)
    const toggle = page.getByRole('button', { name: /طلبات الانتظار|طلب تأجيل أو انتقال أو إلغاء/ })
    await toggle.click()
    const reason = page.getByLabel('سبب الطلب')
    const kind = page.getByLabel('نوع الطلب')
    const submit = page.getByRole('button', { name: 'إرسال للمراجعة' })
    await reason.fill(' سبب تجريبي ')
    await expect(submit).toBeEnabled()
    // Two form submissions in the same event turn, before React renders disabled fields.
    await submit.evaluate((button: HTMLButtonElement) => {
      const form = button.form!
      for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await expect.poll(() => posts.length).toBe(1)
    await expect(reason).toBeDisabled()
    await expect(kind).toBeDisabled()
    await expect(submit).toBeDisabled()
    await expect(toggle).toBeDisabled()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    releaseFirst()
    await expect(page.getByRole('alert')).toHaveText('فشل تجريبي')
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ admissionId: 'admission-qa', kind: 'DEFER', reason: 'سبب تجريبي' })
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('فشل تجريبي')
    expect(posts).toHaveLength(2)
    expect(posts[1]).toEqual(posts[0])
    await reason.fill('سبب مصحح')
    await submit.click()
    await expect(page.getByRole('status')).toHaveText('وصل طلبك إلى صندوق الإدارة.')
    expect(posts).toHaveLength(3)
    expect(posts[2].reason).toBe('سبب مصحح')
    expect(posts[2].requestKey).not.toBe(posts[0].requestKey)
    await expect(page.getByText('تأجيل: بانتظار المعالجة')).toBeVisible()
    await expect(toggle).toBeEnabled()
    // A different admission-review intent has its own destination and retry identity.
    await toggle.click()
    await toggle.click()
    await kind.selectOption('TRANSFER_PROGRAM')
    const destination = page.getByLabel('اسم البرنامج المطلوب')
    await reason.fill('انتقال لاختبار المتابعة')
    await expect(submit).toBeDisabled()
    await destination.fill(' برنامج أ ')
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('فشل تجريبي')
    expect(posts[3]).toMatchObject({ kind: 'TRANSFER_PROGRAM', destinationProgramName: 'برنامج أ' })
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('فشل تجريبي')
    expect(posts[4]).toEqual(posts[3])
    await destination.fill('برنامج ب')
    await submit.click()
    await expect(page.getByRole('status')).toHaveText('وصل طلبك إلى صندوق الإدارة.')
    expect(posts[5].destinationProgramName).toBe('برنامج ب')
    expect(posts[5].requestKey).not.toBe(posts[3].requestKey)
    await expect(page.getByText('البرنامج المطلوب: برنامج ب', { exact: true })).toBeVisible()
    await page.reload()
    await toggle.click()
    await expect(page.getByText('البرنامج المطلوب: برنامج ب', { exact: true })).toBeVisible()

  } finally {
    releaseFirst()
    rmSync(dir, { recursive: true, force: true })
  }
})


test('isolated flexible learning workspaces record an inbox review and show its reason to the waiting student', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.waiting-review-'))
  const origin = 'http://localhost:8124'
  let review: { outcome: string; reason: string } | null = null
  let settlement: 'PAID_RECORD_PRESENT' | 'NO_PAID_RECORD_OBSERVED' = 'PAID_RECORD_PRESENT'
  const writes: unknown[] = []
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {AdminMessagesTab} from '@/components/aact/AdminExtras'
import {StudentLearningWaitingRequests} from '@/components/aact/StudentLearningWaitingRequests'
const student = new URLSearchParams(location.search).get('role') === 'student'
createRoot(document.getElementById('root')).render(student ? <StudentLearningWaitingRequests admissionId="qa-reservation" /> : <AdminMessagesTab />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+output])
    const script = readFileSync(output, 'utf8')
    const base = { name: 'QA Student', email: 'student@example.test', message: 'QA only', createdAt: '2026-12-06T09:00:00Z' }
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (url.pathname === '/api/admin/contact') {
        if (route.request().method() === 'PATCH') {
          const payload = route.request().postDataJSON()
          writes.push(payload)
          review = payload.review
          return route.fulfill({ json: { ok: true, review } })
        }
        const waiting = { ...base, id: 'qa-waiting', subject: 'طلب انتظار QA', handled: !!review,
          waitingRequest: { review, ...(review?.outcome === 'ACCEPT_FOR_PROCESSING' && { settlement }) },
        }
        const generic = { ...base, id: 'qa-generic', subject: 'رسالة عامة QA', handled: false }
        const status = url.searchParams.get('status')
        const messages = [waiting, generic].filter(row => status === 'OPEN' ? !row.handled : status === 'HANDLED' ? row.handled : true)
        return route.fulfill({ json: { messages, total: messages.length } })
      }
      if (url.pathname === '/api/my/learning-waiting-requests' && route.request().method() === 'GET') {
        return route.fulfill({ json: { requests: [{ id: 'qa-request', kind: review?.outcome === 'ACCEPT_FOR_PROCESSING' ? 'TRANSFER' : 'DEFER',
          status: review ? 'HANDLED' : 'SUBMITTED', createdAt: base.createdAt, ...(review ? { review } : {}),
        }] } })
      }
      return route.abort()
    })
    await page.setViewportSize({ width: 390, height: 800 })
    const cases = [
      { outcome: 'RETURNED', label: 'إعادة الطلب لتقديم معلومات إضافية', reason: 'يرجى تحديد وقت مناسب للدراسة' },
      { outcome: 'ACCEPT_FOR_PROCESSING', label: 'موافقة مبدئية على متابعة الإجراء', reason: 'يُمكن متابعة الطلب إداريًا' },
      { outcome: 'REJECTED', label: 'رفض الطلب', reason: 'لا ينطبق هذا المسار على الطلب' },
    ]
    for (const { outcome, label, reason } of cases) {
      review = null
      writes.length = 0
      await page.goto(origin)
      await expect(page.getByRole('heading', { name: 'رسالة عامة QA' })).toBeVisible()
      const reviewSubmit = page.getByRole('button', { name: 'تسجيل قرار المراجعة' })
      await expect(reviewSubmit).toHaveCount(1)
      await expect(reviewSubmit).toBeDisabled()
      await page.getByLabel('قرار المراجعة').selectOption(outcome)
      await page.getByLabel('سبب القرار (يظهر للطالب)').fill(reason)
      await reviewSubmit.click()
      await expect(page.getByRole('heading', { name: 'طلب انتظار QA' })).toHaveCount(0)
      expect(writes).toEqual([{ id: 'qa-waiting', review: { outcome, reason } }])
      if (outcome === 'ACCEPT_FOR_PROCESSING') {
        for (const state of ['PAID_RECORD_PRESENT', 'NO_PAID_RECORD_OBSERVED'] as const) {
          settlement = state
          await page.goto(origin)
          await page.getByRole('combobox').filter({ hasText: 'الجديدة/المفتوحة' }).click()
          await page.getByRole('option', { name: 'المعالجة', exact: true }).click()
          await expect(page.getByText('مراجعة سجل الرسوم قبل بدء الدراسة')).toBeVisible()
          await expect(page.getByText(state === 'PAID_RECORD_PRESENT'
            ? 'يوجد قيد سداد نقدي للرسوم الدراسية في السجل.'
            : 'لم نجد قيد سداد نقدي مثبت للرسوم الدراسية في هذا الطلب.')).toBeVisible()
          await expect(page.getByText(/لا يمكن تأكيد مبلغ متاح/)).toBeVisible()
          await expect(page.getByRole('button', { name: /تنفيذ.*(النقل|الاسترداد)|ردّ المبلغ/ })).toHaveCount(0)
          expect(writes).toHaveLength(1)
        }
      }
      await page.goto(origin + '/?role=student')
      await page.getByRole('button', { name: 'طلب تأجيل أو انتقال أو إلغاء' }).click()
      await expect(page.getByText(new RegExp((outcome === 'ACCEPT_FOR_PROCESSING' ? 'انتقال إلى دفعة أخرى: ' : 'تأجيل: ') + label))).toBeVisible()
      await expect(page.getByText('السبب: ' + reason)).toBeVisible()
      await expect(page.getByText('مراجعة سجل الرسوم قبل بدء الدراسة')).toHaveCount(0)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('isolated flexible learning workspaces offer old unpaid applicants both study modes and confirm exactly the selected one', async ({page}) => {
  const dir=mkdtempSync(join(process.cwd(),'.legacy-study-choice-'))
  const origin='http://localhost:8125'
  try {
    const entry=join(dir,'fixture.tsx'), output=join(dir,'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {StudentLearningCohorts} from '@/components/aact/StudentLearningCohorts'
createRoot(document.getElementById('root')).render(<StudentLearningCohorts />)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const script=readFileSync(output,'utf8')
    const applicant={id:'legacy-app',programId:'legacy-program',programTitle:'برنامج الاختبار القديم'}
    let selected:string|null=null
    const posts:unknown[]=[]
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>'})
      if(u.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:script})
      if(u.pathname==='/api/my/learning-cohorts')return route.fulfill({json:{cohorts:[],legacyStudyChoices:selected?[]:[applicant]}})
      if(u.pathname==='/api/my/study-mode-switch'){
        const payload=route.request().postDataJSON()
        posts.push(payload)
        selected=payload.targetMode
        return route.fulfill({json:{ok:true,studyModeChoice:selected,feeCents:0}})
      }
      return route.abort()
    })
    for(const [mode,label] of [['AI_SELF_STUDY','متابعة الدراسة بالذكاء الاصطناعي'],['HUMAN_LECTURER','الدراسة بمحاضر بشري']]){
      selected=null
      posts.length=0
      await page.setViewportSize({width:390,height:800})
      await page.goto(origin)
      const card=page.getByTestId('legacy-study-choice')
      await expect(card).toBeVisible()
      await expect(card.getByRole('button')).toHaveCount(2)
      await card.getByRole('button',{name:label,exact:true}).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.getByRole('button',{name:'تراجع',exact:true}).click()
      expect(posts).toHaveLength(0)
      await card.getByRole('button',{name:label,exact:true}).click()
      await page.getByRole('button',{name:'تأكيد الاختيار المجاني'}).click()
      await expect(page.getByRole('status')).toContainText('رسوم الحجز والتقسيط محفوظة')
      await expect(card).toHaveCount(0)
      expect(posts).toEqual([{admissionId:applicant.id,targetMode:mode,legacyChoice:true}])
      await page.reload()
      await expect(card).toHaveCount(0)
    }
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})

test('isolated flexible learning workspaces retain read-only waiting history after switching and activation', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.released-waiting-history-'))
  const origin = 'http://localhost:8139'
  const row = { admissionId: 'qa-admission-history', programId: 'qa-program-history', programTitle: 'برنامج الاختبار', title: 'قائمة الانتظار', scheduledStartAt: null }
  const history = { admissionId: row.admissionId, reference: 'QA-REQUEST-HISTORY', programTitle: row.programTitle }
  const receipt = { id: 'qa-decision-history', kind: 'TRANSFER_PROGRAM', status: 'HANDLED', createdAt: '2026-12-06T10:00:00Z',
    destinationProgramName: 'البرنامج المطلوب سابقاً', review: { outcome: 'RETURNED', reason: 'سبب مراجعة سجل الاختبار' } }
  let phase: 'waiting' | 'switched' | 'activated' = 'waiting'
  const reads: string[] = []
  const writes: string[] = []
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {StudentLearningCohorts} from '@/components/aact/StudentLearningCohorts'
createRoot(document.getElementById('root')).render(<StudentLearningCohorts />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+output])
    const script = readFileSync(output, 'utf8')
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (url.pathname === '/api/my/learning-cohorts') return route.fulfill({ json: {
        cohorts: phase === 'activated' ? [] : [{ ...row, enrollmentId: phase + ':qa',
          waiting: phase === 'waiting', status: phase === 'waiting' ? 'WAITING' : 'SWITCHED_ACTIVATION_PENDING' }],
        waitingRequestHistory: phase === 'waiting' ? [] : [history],
      } })
      if (url.pathname !== '/api/my/learning-waiting-requests') return route.abort()
      if (route.request().method() !== 'GET') {
        writes.push(route.request().method())
        return route.fulfill({ status: 405, json: { error: 'Only reads in this fixture' } })
      }
      reads.push(url.searchParams.get('admissionId') || '')
      return route.fulfill({ json: { requests: [receipt] } })
    })

    await page.setViewportSize({ width: 390, height: 800 })
    await page.goto(origin)
    await page.getByRole('button', { name: 'طلب تأجيل أو انتقال أو إلغاء' }).click()
    await expect(page.getByLabel('نوع الطلب')).toBeVisible()
    await expect(page.getByText('السبب: سبب مراجعة سجل الاختبار')).toBeVisible()

    for (const next of ['switched', 'activated'] as const) {
      phase = next
      await page.reload()
      await expect(page.getByRole('heading', { name: 'سجل طلبات الانتظار السابقة' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'طلب تأجيل أو انتقال أو إلغاء' })).toHaveCount(0)
      await page.getByRole('button', { name: 'عرض الطلبات السابقة' }).click()
      await expect(page.getByText('السبب: سبب مراجعة سجل الاختبار')).toBeVisible()
      await expect(page.getByText('البرنامج المطلوب: البرنامج المطلوب سابقاً')).toBeVisible()
      await expect(page.getByLabel('نوع الطلب')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'إرسال للمراجعة' })).toHaveCount(0)
      if (next === 'activated') await expect(page.getByText(/عند إطلاق الدفعة الجديدة/)).toHaveCount(0)
    }
    expect(reads).toEqual([row.admissionId, row.admissionId, row.admissionId])
    expect(writes).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


const origin = 'http://127.0.0.1:8138'
const programs = [
  { id: 'p-a', slug: 'qa-a', titleAr: 'ماجستير تجريبي', category: 'MASTERS', specialty: 'علم النفس التجريبي', price: 800, registrationStatus: 'OPEN' },
  { id: 'p-b', slug: 'qa-b', titleAr: 'ماجستير تجريبي', category: 'MASTERS', specialty: 'إدارة تجريبية', price: 400, registrationStatus: 'OPEN' },
  { id: 'p-c', slug: 'qa-c', titleAr: 'شهادة دولية تجريبية', category: 'INTL_CERT', price: 200, registrationStatus: 'OPEN' },
]

async function setup(page: Page, prefilled: boolean, sameGrant = false) {
  const catalogue = sameGrant ? programs.map(p => p.id === 'p-b' ? { ...p, titleAr: 'ماجستير الإدارة التجريبي' } : p) : programs
  await page.setViewportSize({ width: 390, height: 844 })
  const dir = mkdtempSync(join(process.cwd(), '.apply-selection-'))
  const entry = join(dir, 'fixture.tsx')
  const output = join(dir, 'fixture.js')
  let script: string
  try {
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'طالب اختبار تجريبي',email:'qa@example.test'},view:'apply',applyTab:'apply',applyProgramId:${prefilled ? "'p-a'" : 'null'},applyProgramTitle:${prefilled ? "'ماجستير تجريبي'" : 'null'}})
createRoot(document.getElementById('root')!).render(<ApplyView />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    script = readFileSync(output, 'utf8')
  } finally { rmSync(dir, { recursive: true, force: true }) }
  const availability: string[] = []
  const posts: string[] = []
  let heldProgram = ''
  let releaseOffer: (() => void) | undefined
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (route.request().method() !== 'GET') {
      if (url.pathname === '/api/admissions' && route.request().method() === 'POST') {
        posts.push(route.request().postData() || '')
        // No admission is ever created; only capture the real multipart payload.
        return route.fulfill({ status: 400, json: { error: 'توقف اختبار معزول قبل الإنشاء' } })
      }
      return route.abort()
    }
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
    if (url.pathname === '/api/programs') return route.fulfill({ json: { programs: catalogue } })
    if (url.pathname === '/api/settings') return route.fulfill({ json: { values: { FEE_APPLICATION: '30' } } })
    if (url.pathname === '/api/admissions') return route.fulfill({ json: { applications: [] } })
    if (url.pathname === '/api/payments/scholarship-availability') {
      const id = url.searchParams.get('programId') || ''
      availability.push(id)
      const program = catalogue.find(p => p.id === id)
      if (id === heldProgram) await new Promise<void>(resolve => { releaseOffer = resolve })
      const generalOffer = program && id !== 'p-c' ? {
        definitionId: 'qa-grant', title: sameGrant ? 'منحة نهاية العام التجريبية' : 'منحة ' + id, valueMode: 'PERCENT', percentBps: 5000,
        coverage: 'TUITION', originalCents: program.price * 100, discountCents: program.price * 50, discountedCents: program.price * 50,
      } : null
      return route.fulfill({ json: { enabled: true, campaigns: [], generalOffer } })
    }
    return route.abort()
  })
  return { availability, posts, hold: (id = 'p-b') => { heldProgram = id }, release: () => releaseOffer?.() }
}

const grant = (page: Page) => page.getByText(/منحة عامة متاحة:/)
const type = (page: Page) => page.getByRole('combobox').nth(2)
const programme = (page: Page) => page.getByRole('combobox').nth(3)

test('isolated flexible learning workspaces: the application prefill never overrides the current scholarship or admission programme', async ({ page }) => {
  const { availability, posts } = await setup(page, true)
  await page.goto(origin)
  await expect(programme(page)).toHaveText(/علم النفس التجريبي/)
  await expect(grant(page)).toHaveText('منحة عامة متاحة: منحة p-a')
  await programme(page).click()
  await page.getByRole('option', { name: /إدارة تجريبية/ }).click()
  await expect(grant(page)).toHaveText('منحة عامة متاحة: منحة p-b')
  await expect(page.getByText(/اخترت:.*إدارة تجريبية/)).toBeVisible()
  await expect(page.getByText(/اخترت:.*علم النفس التجريبي/)).toHaveCount(0)
  await type(page).click()
  await page.getByRole('option', { name: 'الشهادات الدولية', exact: true }).click()
  await expect(grant(page)).toHaveCount(0)
  await expect(page.getByText(/اخترت:/)).toHaveCount(0)
  await programme(page).click()
  await page.getByRole('option', { name: /شهادة دولية تجريبية/ }).click()
  await expect.poll(() => availability).toEqual(['p-a', 'p-b', 'p-c'])
  await expect(grant(page)).toHaveCount(0)
  expect(posts).toEqual([])
  await page.locator('#ad-name').fill('طالب اختبار تجريبي')
  await page.locator('#ad-email').fill('qa@example.test')
  await page.locator('#ad-nid').fill('QA123456')
  await page.locator('#ad-phone').fill('+15550101010')
  await page.locator('#ad-country').click()
  await page.getByRole('option', { name: 'الأردن', exact: true }).click()
  for (const input of await page.locator('input[type=file]').all()) {
    await input.setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('Only synthetic fixture') })
  }
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم' }).click()
  await expect.poll(() => posts.length).toEqual(1)
  expect(posts[0]).toMatch(/name="programId"\r\n\r\np-c\r\n/)
  expect(posts[0]).toMatch(/name="program"\r\n\r\nشهادة دولية تجريبية\r\n/)
  expect(posts[0]).not.toMatch(/name="programId"\r\n\r\np-a\r\n/)
})

test('isolated flexible learning workspaces: a restored canonical draft wins over an old link and late offers stay hidden', async ({ page }) => {
  const { availability, hold, release } = await setup(page, true)
  await page.addInitScript(() => sessionStorage.setItem('aact-apply-draft', JSON.stringify({
    programId: 'p-b', selectedCategory: 'MASTERS', form: { program: 'ماجستير تجريبي' },
  })))
  hold()
  await page.goto(origin)
  await expect(programme(page)).toHaveText(/إدارة تجريبية/)
  await expect.poll(() => availability).toEqual(['p-b'])
  await type(page).click()
  await page.getByRole('option', { name: 'الشهادات الدولية', exact: true }).click()
  await expect(grant(page)).toHaveCount(0)
  await programme(page).click()
  await page.getByRole('option', { name: /شهادة دولية تجريبية/ }).click()
  await expect.poll(() => availability).toEqual(['p-b', 'p-c'])
  const late = page.waitForResponse(response => response.url().includes('scholarship-availability?programId=p-b'))
  release()
  await (await late).finished()
  await expect(grant(page)).toHaveCount(0)
  await expect(programme(page)).toHaveText(/شهادة دولية تجريبية/)
})

test('isolated flexible learning workspaces: a URL programme is consumed once, not restored when the applicant clears it', async ({ page }) => {
  const { availability } = await setup(page, false)
  await page.goto(origin + '/?program=qa-b')
  await expect(programme(page)).toHaveText(/إدارة تجريبية/)
  await expect(grant(page)).toHaveText('منحة عامة متاحة: منحة p-b')
  await type(page).click()
  await page.getByRole('option', { name: 'الشهادات الدولية', exact: true }).click()
  await expect(grant(page)).toHaveCount(0)
  await programme(page).click()
  await page.getByRole('option', { name: /شهادة دولية تجريبية/ }).click()
  await expect.poll(() => availability).toEqual(['p-b', 'p-c'])
  await expect(grant(page)).toHaveCount(0)
})


test('isolated flexible learning workspaces: a general grant keeps the same identity while the selected programme changes its price', async ({ page }) => {
  const { availability, posts, hold, release } = await setup(page, true, true)
  hold('p-a')
  await page.goto(origin)
  await expect(programme(page)).toHaveText(/علم النفس التجريبي/)
  await expect.poll(() => availability).toEqual(['p-a'])
  await expect(grant(page)).toHaveCount(0)
  await programme(page).click()
  await page.getByRole('option', { name: /إدارة تجريبية/ }).click()
  await expect.poll(() => availability).toEqual(['p-a', 'p-b'])
  await expect(grant(page)).toHaveText('منحة عامة متاحة: منحة نهاية العام التجريبية')
  const price = page.getByText(/سعر البرنامج:/)
  await expect(price).toContainText('$400')
  await expect(price).toContainText('$200')
  const late = page.waitForResponse(response => response.url().includes('scholarship-availability?programId=p-a'))
  release()
  await (await late).finished()
  await expect(grant(page)).toHaveText('منحة عامة متاحة: منحة نهاية العام التجريبية')
  await expect(price).toContainText('$400')
  await expect(price).toContainText('$200')
  await expect(price).not.toContainText('$800')
  await expect(page.getByText(/اخترت:.*إدارة تجريبية/)).toBeVisible()
  expect(posts).toEqual([])
  await page.locator('#ad-name').fill('طالب اختبار تجريبي')
  await page.locator('#ad-email').fill('qa@example.test')
  await page.locator('#ad-nid').fill('QA123456')
  await page.locator('#ad-phone').fill('+15550101010')
  await page.locator('#ad-country').click()
  await page.getByRole('option', { name: 'الأردن', exact: true }).click()
  for (const input of await page.locator('input[type=file]').all()) {
    await input.setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('Only synthetic fixture') })
  }
  await page.getByRole('checkbox').check()
  await expect(price).toContainText('$400')
  await expect(price).toContainText('$200')
  await expect(price).not.toContainText('$800')
  await page.getByRole('button', { name: 'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم' }).click()
  await expect.poll(() => posts.length).toEqual(1)
  expect(posts[0]).toMatch(/name="programId"\r\n\r\np-b\r\n/)
  expect(posts[0]).toMatch(/name="program"\r\n\r\nماجستير الإدارة التجريبي\r\n/)
  expect(posts[0]).not.toMatch(/name="programId"\r\n\r\np-a\r\n/)
})

test('isolated flexible learning workspaces resume interrupted admission uploads and finalization without creating another request', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.admission-upload-recovery-'))
  const origin = 'http://127.0.0.1:8139'
  const requiredDocs = [{ type: 'ID', label: 'الهوية المطلوبة' }, { type: 'CV', label: 'السيرة المطلوبة' }]
  const program = { id: 'qa-p', slug: 'qa-p', titleAr: 'برنامج اصطناعي', category: 'MASTERS', specialty: 'اختبار الاستكمال', price: 400, registrationStatus: 'OPEN', admissionRules: { requiredDocuments: ['ID', 'CV'] } }
  const saved = new Set<string>()
  const attempts: string[] = []
  let exists = false
  let completed = false
  let stagePosts = 0
  let finalizePosts = 0
  let failFirstId = true
  let failNextRead = false
  let failFirstCv = true
  const app = () => ({
    id: 'qa-admission', reference: 'QA-UPLOAD', programId: 'qa-p', program: program.titleAr, fullName: 'طالب اختبار تجريبي',
    isStudyProgram: true, status: completed ? 'AWAITING_FEE' : 'UPLOADING_DOCUMENTS',
    requiredDocs, missingDocs: requiredDocs.filter(doc => !saved.has(doc.type)),
    canResumeDocumentUpload: !completed, pendingUploadDocs: completed ? null : requiredDocs.filter(doc => !saved.has(doc.type)),
    payments: completed ? [{ invoiceNo: 'QA-INVOICE', purpose: 'APPLICATION_FEE', status: 'UNPAID', amount: 30, description: 'رسوم الاختبار' }] : [],
  })
  const fixtureFile = { name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('Only synthetic data') }
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'طالب اختبار تجريبي',email:'qa@example.test',country:'الأردن'},view:'apply',applyTab:'apply',applyProgramId:'qa-p',applyProgramTitle:'برنامج اصطناعي'})
createRoot(document.getElementById('root')!).render(<ApplyView />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    const script = readFileSync(output,'utf8')
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (url.pathname === '/api/programs') return route.fulfill({ json: { programs: [program] } })
      if (url.pathname === '/api/settings') return route.fulfill({ json: { values: { FEE_APPLICATION: '30' } } })
      if (url.pathname === '/api/payments/scholarship-availability') return route.fulfill({ json: { enabled: false, campaigns: [] } })
      if (url.pathname === '/api/admissions' && route.request().method() === 'GET') {
        if (failNextRead) {
          failNextRead = false
          return route.fulfill({ status: 503, json: { error: 'تعذر الاتصال الاصطناعي أثناء قراءة الطلب' } })
        }
        return route.fulfill({ json: { applications: exists ? [app()] : [] } })
      }
      if (url.pathname === '/api/admissions' && route.request().method() === 'POST') {
        stagePosts++; exists = true
        return route.fulfill({ json: { reference: 'QA-UPLOAD', applicationId: 'qa-admission', uploadToken: 'qa-synthetic-token', staged: true } })
      }
      if (url.pathname === '/api/admissions/files' && route.request().method() === 'POST') {
        const body = route.request().postData() || ''
        expect(body).toMatch(/name="applicationId"\r\n\r\nqa-admission\r\n/)
        const type = body.match(/name="docType"\r\n\r\n([^\r\n]+)/)?.[1] || ''
        attempts.push(type)
        if ((type === 'ID' && failFirstId) || (type === 'CV' && failFirstCv)) {
          if (type === 'ID') { failFirstId = false; failNextRead = true }
          else failFirstCv = false
          return route.fulfill({ status: 503, json: { error: 'فشل رفع اصطناعي' } })
        }
        saved.add(type)
        return route.fulfill({ json: { ok: true, documentsCount: saved.size } })
      }
      if (url.pathname === '/api/admissions/finalize' && route.request().method() === 'POST') {
        finalizePosts++
        expect(route.request().postDataJSON()).toMatchObject({ applicationId: 'qa-admission', reference: 'QA-UPLOAD', resume: true })
        expect([...saved].sort()).toEqual(['CV', 'ID'])
        if (finalizePosts === 1) return route.fulfill({ status: 503, json: { error: 'فشل إكمال اصطناعي' } })
        completed = true
        return route.fulfill({ json: { message: 'تم الاستلام في الاختبار', reference: 'QA-UPLOAD' } })
      }
      return route.abort()
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin)
    await expect(page.getByRole('combobox').nth(3)).toHaveText(/اختبار الاستكمال/)
    await page.locator('#ad-name').fill('طالب اختبار تجريبي')
    await page.locator('#ad-email').fill('qa@example.test')
    await page.locator('#ad-nid').fill('QA123456')
    await page.locator('#ad-phone').fill('+15550101010')
    await expect(page.locator('#ad-country')).toHaveText('الأردن')
    const initialInputs = page.locator('input[type=file]')
    await expect(initialInputs).toHaveCount(2)
    await initialInputs.nth(0).setInputFiles({ ...fixtureFile, buffer: Buffer.alloc(0) })
    await initialInputs.nth(1).setInputFiles(fixtureFile)
    await page.getByRole('checkbox').check()
    const initialSubmit = page.getByRole('button', { name: 'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم' })
    await expect(initialSubmit).toBeDisabled()
    expect(stagePosts).toBe(0)
    await initialInputs.nth(0).setInputFiles(fixtureFile)
    await initialSubmit.click()
    const check = page.getByRole('button', { name: 'تحقق من حالة الطلب قبل إعادة المحاولة' })
    await expect(check).toBeVisible()
    await expect(initialSubmit).toBeDisabled()
    expect(stagePosts).toBe(1)
    await check.click()
    const recovery = page.getByRole('region', { name: 'استكمال مستندات الطلب' })
    await expect(recovery).toBeVisible()
    expect(stagePosts).toBe(1)
    expect(attempts).toEqual(['ID'])
    expect(finalizePosts).toBe(0)
    // Reload loses browser File objects, not the official saved request.
    await page.reload()
    await expect(recovery).toBeVisible()
    await recovery.getByLabel('الهوية المطلوبة').setInputFiles(fixtureFile)
    await recovery.getByLabel('السيرة المطلوبة').setInputFiles(fixtureFile)
    await recovery.getByRole('button', { name: 'إكمال تقديم الطلب' }).click()
    await expect(recovery.getByLabel('الهوية المطلوبة')).toHaveCount(0)
    await expect(recovery.getByLabel('السيرة المطلوبة')).toBeVisible()
    expect(attempts).toEqual(['ID', 'ID', 'CV'])
    expect(finalizePosts).toBe(0)
    await page.reload()
    await expect(recovery.getByLabel('الهوية المطلوبة')).toHaveCount(0)
    await recovery.getByLabel('السيرة المطلوبة').setInputFiles(fixtureFile)
    await recovery.getByRole('button', { name: 'إكمال تقديم الطلب' }).click()
    await expect(recovery.getByText('جميع المستندات المطلوبة محفوظة. أكمل تقديم الطلب.')).toBeVisible()
    await expect(recovery.getByRole('alert')).toContainText('لم يكتمل تقديم الطلب')
    expect(finalizePosts).toBe(1)
    // No new file upload when only the final response failed.
    await page.reload()
    await expect(recovery.getByText('جميع المستندات المطلوبة محفوظة. أكمل تقديم الطلب.')).toBeVisible()
    await recovery.getByRole('button', { name: 'إكمال تقديم الطلب' }).click()
    await expect(recovery).toHaveCount(0)
    await expect(page.getByText('QA-INVOICE', { exact: true }).first()).toBeVisible()
    expect(stagePosts).toBe(1)
    expect(attempts).toEqual(['ID', 'ID', 'CV', 'CV'])
    expect(finalizePosts).toBe(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('isolated flexible learning workspaces surface an existing study upload outside the ten recent requests',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.old-study-upload-'))
  const origin='http://127.0.0.1:8138'
  const requiredDocs=[{type:'ID',label:'الهوية المطلوبة'},{type:'CV',label:'السيرة المطلوبة'}]
  const program={id:'qa-old-program',slug:'qa-old-program',titleAr:'برنامج اصطناعي قديم',category:'MASTERS',specialty:'استكمال طلب قديم',price:400,registrationStatus:'OPEN',admissionRules:{requiredDocuments:['ID','CV']}}
  let stagePosts=0,finalizePosts=0,completed=false
  const saved=new Set(['ID']),uploads:string[]=[]
  const app=()=>({id:'qa-old-admission',reference:'QA-OLD-UPLOAD',programId:program.id,program:program.titleAr,fullName:'طالب اختبار تجريبي',isStudyProgram:true,status:completed?'AWAITING_FEE':'UPLOADING_DOCUMENTS',requiredDocs,missingDocs:requiredDocs.filter(d=>!saved.has(d.type)),canResumeDocumentUpload:!completed,pendingUploadDocs:completed?null:requiredDocs.filter(d=>!saved.has(d.type)),payments:completed?[{invoiceNo:'QA-OLD-INVOICE',purpose:'APPLICATION_FEE',status:'UNPAID',amount:30,description:'رسوم الاختبار'}]:[]})
  const recent=Array.from({length:10},(_,i)=>({id:'recent-'+i,reference:'QA-R-'+i,programId:'other-'+i,program:'خدمة سابقة',isStudyProgram:false,status:'REJECTED',payments:[]}))
  const fixtureFile={name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from('Only synthetic data')}
  try{
    const entry=join(dir,'fixture.tsx'),out=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'طالب اختبار تجريبي',email:'qa@example.test',country:'الأردن'},view:'apply',applyTab:'apply',applyProgramId:'qa-old-program',applyProgramTitle:'برنامج اصطناعي قديم'})
createRoot(document.getElementById('root')!).render(<ApplyView />)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+out])
    const script=readFileSync(out,'utf8')
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin!==origin)return route.abort()
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>'})
      if(url.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:script})
      if(url.pathname==='/api/programs')return route.fulfill({json:{programs:[program]}})
      if(url.pathname==='/api/settings')return route.fulfill({json:{values:{FEE_APPLICATION:'30'}}})
      if(url.pathname==='/api/payments/scholarship-availability')return route.fulfill({json:{enabled:false,campaigns:[]}})
      if(url.pathname==='/api/admissions'&&route.request().method()==='GET'){
        if(url.searchParams.get('ref')==='QA-OLD-UPLOAD')return route.fulfill({json:{verified:true,application:app()}})
        return route.fulfill({json:{applications:recent}})
      }
      if(url.pathname==='/api/admissions'&&route.request().method()==='POST'){
        stagePosts++
        return route.fulfill({json:{reference:'QA-OLD-UPLOAD',applicationId:'qa-old-admission',uploadToken:'qa-token',staged:true,existingOpen:true}})
      }
      if(url.pathname==='/api/admissions/files'){
        const body=route.request().postData()||''
        expect(body).toMatch(/name="applicationId"\r\n\r\nqa-old-admission\r\n/)
        const type=body.match(/name="docType"\r\n\r\n([^\r\n]+)/)?.[1]||''
        uploads.push(type);saved.add(type)
        return route.fulfill({json:{ok:true}})
      }
      if(url.pathname==='/api/admissions/finalize'){
        finalizePosts++;expect(route.request().postDataJSON()).toMatchObject({applicationId:'qa-old-admission',reference:'QA-OLD-UPLOAD',resume:true})
        expect([...saved].sort()).toEqual(['CV','ID']);completed=true
        return route.fulfill({json:{reference:'QA-OLD-UPLOAD',message:'تم الاستلام'}})
      }
      return route.abort()
    })
    await page.setViewportSize({width:390,height:844})
    await page.goto(origin)
    await expect(page.getByRole('combobox').nth(3)).toHaveText(/استكمال طلب قديم/)
    await page.locator('#ad-name').fill('طالب اختبار تجريبي')
    await page.locator('#ad-email').fill('qa@example.test')
    await page.locator('#ad-nid').fill('QA123456')
    await page.locator('#ad-phone').fill('+15550101010')
    const inputs=page.locator('input[type=file]')
    await expect(inputs).toHaveCount(2)
    await inputs.nth(0).setInputFiles(fixtureFile);await inputs.nth(1).setInputFiles(fixtureFile)
    await page.getByRole('checkbox').check()
    await page.getByRole('button',{name:'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم'}).click()
    const recovery=page.getByRole('region',{name:'استكمال مستندات الطلب'})
    await expect(recovery).toBeVisible()
    await expect(recovery.getByLabel('الهوية المطلوبة')).toHaveCount(0)
    await expect(recovery.getByLabel('السيرة المطلوبة')).toBeVisible()
    expect(stagePosts).toBe(1)
    await recovery.getByRole('button',{name:'إكمال تقديم الطلب'}).click()
    await expect(page.getByText('QA-OLD-INVOICE',{exact:true}).first()).toBeVisible()
    expect(uploads).toEqual(['CV'])
    expect(finalizePosts).toBe(1)
    expect(stagePosts).toBe(1)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('isolated flexible learning workspaces resume a verified service replacement from tracking without reuploading saved documents', async ({ page }) => {
  const dir = mkdtempSync(join(process.cwd(), '.service-upload-recovery-'))
  const origin = 'http://127.0.0.1:8140'
  const docs = [{ type: 'ID', label: 'هوية بديلة' }, { type: 'CV', label: 'سيرة ناقصة' }]
  const saved = new Set<string>(['PHOTO'])
  const uploads: string[] = []
  let completed = false
  const app = () => ({
    id: 'qa-service', reference: 'QA-SERVICE', program: 'خدمة اصطناعية', fullName: 'طالب اختبار تجريبي', isStudyProgram: false,
    status: completed ? 'UNDER_REVIEW' : 'DOCUMENTS_NEED_REPLACEMENT',
    canResumeDocumentUpload: !completed, pendingUploadDocs: completed ? null : docs.filter(doc => !saved.has(doc.type)),
    documentReplacementRequest: completed ? null : { docTypes: ['ID'], note: 'هوية جديدة مطلوبة' },
    replacementUploadToken: completed ? null : 'synthetic-replacement-token', payments: [],
  })
  try {
    const entry = join(dir, 'fixture.tsx')
    const output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'طالب اختبار تجريبي',email:'qa@example.test'},view:'apply',applyTab:'apply'})
createRoot(document.getElementById('root')!).render(<ApplyView />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    const script = readFileSync(output,'utf8')
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>' })
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (url.pathname === '/api/programs') return route.fulfill({ json: { programs: [] } })
      if (url.pathname === '/api/settings') return route.fulfill({ json: { values: { FEE_APPLICATION: '30' } } })
      if (url.pathname === '/api/admissions' && route.request().method() === 'GET') return route.fulfill({ json: { applications: [app()], application: app() } })
      if (url.pathname === '/api/admissions/files' && route.request().method() === 'POST') {
        const payload = route.request().postData() || ''
        expect(payload).toMatch(/name="applicationId"\r\n\r\nqa-service\r\n/)
        const type = payload.match(/name="docType"\r\n\r\n([^\r\n]+)/)?.[1] || ''
        uploads.push(type); saved.add(type)
        return route.fulfill({ json: { ok: true } })
      }
      if (url.pathname === '/api/admissions/finalize') {
        expect(route.request().postDataJSON()).toMatchObject({ applicationId: 'qa-service', reference: 'QA-SERVICE', resume: true })
        expect([...saved].sort()).toEqual(['CV', 'ID', 'PHOTO'])
        completed = true
        return route.fulfill({ json: { message: 'استكمال اصطناعي ناجح' } })
      }
      return route.abort()
    })
    await page.goto(origin)
    // Service requests do not block the new application form, but their
    // existing record has an independent recovery control in tracking.
    await page.getByRole('button', { name: 'عرض', exact: true }).click()
    const recovery = page.getByRole('region', { name: 'استكمال مستندات الطلب' })
    await expect(recovery).toBeVisible()
    await expect(recovery.locator('input[type=file]')).toHaveCount(2)
    const file = { name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') }
    await recovery.getByLabel('هوية بديلة').setInputFiles(file)
    await recovery.getByLabel('سيرة ناقصة').setInputFiles(file)
    await recovery.getByRole('button', { name: 'إكمال تقديم الطلب' }).click()
    await expect(recovery).toHaveCount(0)
    expect(uploads).toEqual(['ID', 'CV'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const mode of ['fresh', 'resume', 'lost', 'replacement'] as const) {
  test(`isolated flexible learning workspaces show only confirmed initial study receipts in campus iframe (${mode})`, async ({ page }) => {
    const dir = mkdtempSync(join(process.cwd(), '.campus-admission-receipt-'))
    const origin = 'http://127.0.0.1:8177'
    const program = { id: 'qa-p', slug: 'qa-p', titleAr: 'برنامج اصطناعي', category: 'MASTERS', specialty: 'اختبار الاستكمال', price: 400, registrationStatus: 'OPEN', admissionRules: { requiredDocuments: ['ID', 'CV'] } }
    const docs = [{ type: 'ID', label: 'الهوية المطلوبة' }, { type: 'CV', label: 'السيرة المطلوبة' }]
    const invoice = { invoiceNo: 'QA-INVOICE', purpose: 'APPLICATION_FEE', status: 'UNPAID', amount: 30, description: 'رسوم الاختبار' }
    const saved = new Set<string>(mode === 'fresh' ? [] : ['ID'])
    let exists = mode !== 'fresh', completed = false, stagePosts = 0, finalizePosts = 0
    const uploads: string[] = [], events: unknown[] = []
    const record = () => ({ id: 'qa-admission', reference: 'QA-UPLOAD', programId: 'qa-p', program: program.titleAr, fullName: 'طالب اختبار تجريبي', isStudyProgram: true,
      status: completed ? 'AWAITING_FEE' : mode === 'replacement' ? 'DOCUMENTS_NEED_REPLACEMENT' : 'UPLOADING_DOCUMENTS',
      requiredDocs: docs, missingDocs: docs.filter(doc => !saved.has(doc.type)), canResumeDocumentUpload: !completed,
      pendingUploadDocs: completed ? null : docs.filter(doc => !saved.has(doc.type)), payments: completed ? [invoice] : [],
      documentReplacementRequest: mode === 'replacement' && !completed ? { docTypes: ['CV'], note: 'طلب استبدال اصطناعي' } : null,
    })
    try {
      const parent = join(dir, 'parent.tsx'), child = join(dir, 'child.tsx')
      writeFileSync(parent, `import {createRoot} from 'react-dom/client'
import {CampusService} from '@/components/campus/CampusService'
createRoot(document.getElementById('root')!).render(<div data-campus-live><CampusService service={{href:'/apply?program=qa-p',label:'طلب التحاق اختباري'}} close={()=>{}}/></div>)`)
      writeFileSync(child, `import {createRoot} from 'react-dom/client'
import {ApplyView} from '@/components/aact/ApplyView'
import {useAppStore} from '@/lib/store'
useAppStore.setState({user:{id:'qa',role:'STUDENT',name:'طالب اختبار تجريبي',email:'qa@example.test',country:'الأردن'},view:'apply',applyTab:'apply',applyProgramId:'qa-p',applyProgramTitle:'برنامج اصطناعي'})
createRoot(document.getElementById('root')!).render(<ApplyView />)`)
      for (const name of ['parent', 'child']) execFileSync('bun', ['build', join(dir, name+'.tsx'), '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile='+join(dir,name+'.js')])
      const html = (name: string) => `<html dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/${name}.js"></script></html>`
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url())
        if (url.origin !== origin) return route.abort()
        if (url.pathname === '/') return route.fulfill({contentType:'text/html',body:html('parent')})
        if (url.pathname === '/apply') return route.fulfill({contentType:'text/html',body:html('child')})
        if (['/parent.js', '/child.js'].includes(url.pathname)) return route.fulfill({contentType:'text/javascript',body:readFileSync(join(dir,url.pathname.slice(1)),'utf8')})
        if (url.pathname === '/api/programs') return route.fulfill({json:{programs:[program]}})
        if (url.pathname === '/api/settings') return route.fulfill({json:{values:{FEE_APPLICATION:'30'}}})
        if (url.pathname === '/api/payments/scholarship-availability') return route.fulfill({json:{enabled:false,campaigns:[]}})
        if (url.pathname === '/api/admissions' && req.method() === 'GET') return route.fulfill({json:{applications:exists?[record()]:[],application:exists?record():null}})
        if (url.pathname === '/api/admissions' && req.method() === 'POST') { stagePosts++; exists=true; return route.fulfill({json:{reference:'QA-UPLOAD',applicationId:'qa-admission',uploadToken:'qa-synthetic-token',staged:true}}) }
        if (url.pathname === '/api/admissions/files' && req.method() === 'POST') {
          const body = req.postData() || ''
          expect(body).toMatch(/name="applicationId"\r\n\r\nqa-admission\r\n/)
          const type = body.match(/name="docType"\r\n\r\n([^\r\n]+)/)?.[1] || ''
          uploads.push(type); saved.add(type); return route.fulfill({json:{ok:true}})
        }
        if (url.pathname === '/api/admissions/finalize' && req.method() === 'POST') {
          finalizePosts++; expect(req.postDataJSON()).toMatchObject({applicationId:'qa-admission',reference:'QA-UPLOAD',resume:true})
          expect([...saved].sort()).toEqual(['CV','ID'])
          if (mode === 'resume' && finalizePosts === 1) return route.fulfill({status:503,json:{error:'فشل إكمال اصطناعي'}})
          completed=true
          if (mode === 'lost') return route.fulfill({status:503,json:{error:'فقد الرد بعد الحفظ الاصطناعي'}})
          return route.fulfill({json:{message:'تم الاستلام في الاختبار',reference:'QA-UPLOAD',invoice,newStudySubmission:mode!=='replacement'}})
        }
        if (url.pathname === '/api/campus/hub' && req.method() === 'POST') { events.push(req.postDataJSON()); return route.fulfill({json:{ok:true}}) }
        return route.abort()
      })
      await page.setViewportSize({width:390,height:844})
      await page.goto(origin)
      const dialog = page.getByRole('dialog',{name:'طلب التحاق اختباري'})
      const iframe = dialog.locator('iframe[name="academy-campus-service"]')
      const childFrame = iframe.contentFrame()
      const receipt = dialog.getByText('استلمت المنصة الطلب. احتفظ برمز التتبّع وراجع الفاتورة إن ظهرت. القبول يخضع للمراجعة.',{exact:true})
      await expect(dialog).toBeVisible(); await expect(iframe).toBeVisible()
      // False same-origin message from the top-level window and wrong-origin
      // synthetic event from the real iframe both fail the listener guard.
      await page.evaluate(() => {
        const data = {type:'campus:application-finalized',applicationId:'qa-admission'}
        window.postMessage(data, window.location.origin)
        const frame = document.querySelector<HTMLIFrameElement>('iframe[name="academy-campus-service"]')!
        window.dispatchEvent(new MessageEvent('message',{data,origin:'https://wrong.invalid',source:frame.contentWindow}))
      })
      await expect(receipt).toHaveCount(0); expect(events).toHaveLength(0)
      const file = {name:'synthetic.txt',mimeType:'text/plain',buffer:Buffer.from('Only synthetic data')}
      if (mode === 'fresh') {
        await expect(childFrame.getByRole('combobox').nth(3)).toHaveText(/اختبار الاستكمال/)
        await childFrame.locator('#ad-name').fill('طالب اختبار تجريبي'); await childFrame.locator('#ad-email').fill('qa@example.test')
        await childFrame.locator('#ad-nid').fill('QA123456'); await childFrame.locator('#ad-phone').fill('+15550101010')
        const inputs = childFrame.locator('input[type=file]'); await expect(inputs).toHaveCount(2)
        await inputs.nth(0).setInputFiles(file); await inputs.nth(1).setInputFiles(file); await childFrame.getByRole('checkbox').check()
        await childFrame.getByRole('button',{name:'تقديم طلب الالتحاق وإصدار فاتورة رسوم التقديم'}).click()
      } else {
        const recovery = childFrame.getByRole('region',{name:'استكمال مستندات الطلب'})
        await expect(recovery).toBeVisible(); await expect(recovery.getByLabel('الهوية المطلوبة')).toHaveCount(0)
        await recovery.getByLabel('السيرة المطلوبة').setInputFiles(file)
        await recovery.getByRole('button',{name:'إكمال تقديم الطلب'}).click()
        if (mode === 'resume') {
          await expect(recovery.getByRole('alert')).toContainText('لم يكتمل تقديم الطلب')
          await expect(recovery.getByText('جميع المستندات المطلوبة محفوظة. أكمل تقديم الطلب.')).toBeVisible()
          await expect(receipt).toHaveCount(0); expect(events).toHaveLength(0)
          await recovery.getByRole('button',{name:'إكمال تقديم الطلب'}).click()
        }
        await expect(recovery).toHaveCount(0)
        await expect(childFrame.getByText('QA-INVOICE',{exact:true}).first()).toBeVisible()
      }
      if (mode === 'fresh' || mode === 'resume') {
        await expect(receipt).toBeVisible(); await expect.poll(() => events.length).toBe(1)
        expect(events).toEqual([{desk:'admissions-officer',action:'event',event:'submitted'}])
        // Duplicate authenticated-source event for this same application must
        // not increment the metric. No submission data goes to the metric.
        await page.evaluate(() => {
          const state = window as Window & { qaDuplicateSeen?: boolean; qaDuplicateMetric?: number }
          state.qaDuplicateSeen = false; state.qaDuplicateMetric = 0
          const originalFetch = window.fetch.bind(window)
          window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
            if (input === '/api/campus/hub' && init?.method === 'POST') state.qaDuplicateMetric!++
            return originalFetch(input, init)
          }, window.fetch)
          window.addEventListener('message', event => {
            if (event.data?.type === 'campus:application-finalized' && event.data?.applicationId === 'qa-admission') state.qaDuplicateSeen = true
          }, {once:true})
        })
        await page.frame({name:'academy-campus-service'})!.evaluate(() => window.parent.postMessage({type:'campus:application-finalized',applicationId:'qa-admission'},window.location.origin))
        await page.waitForFunction(() => (window as Window & { qaDuplicateSeen?: boolean }).qaDuplicateSeen === true)
        expect(await page.evaluate(() => (window as Window & { qaDuplicateMetric?: number }).qaDuplicateMetric)).toBe(0)
        expect(events).toHaveLength(1)
      } else {
        await expect(receipt).toHaveCount(0); expect(events).toHaveLength(0)
      }
      expect(stagePosts).toBe(mode==='fresh'?1:0)
      expect(finalizePosts).toBe(mode==='resume'?2:1)
      expect(uploads).toEqual(mode==='fresh'?['ID','CV']:['CV'])
    } finally {
      rmSync(dir,{recursive:true,force:true})
    }
  })
}

test('isolated flexible learning workspaces explain an active refund blocker without preventing human review',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.student-refund-block-'))
  const origin='http://student-refund-block.test'
  let blocked=true
  let writes=0
  try {
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {StudentLearningCohorts} from '@/components/aact/StudentLearningCohorts'
createRoot(document.getElementById('root')).render(<StudentLearningCohorts/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const script=readFileSync(output,'utf8')
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>'})
      if(u.pathname==='/app.js')return route.fulfill({contentType:'application/javascript',body:script})
      if(u.pathname==='/api/my/learning-cohorts')return route.fulfill({json:{cohorts:[
        {enrollmentId:'waiting:a',admissionId:'a',programId:'p',programTitle:'برنامج الانتظار',title:'قائمة الانتظار',status:'WAITING',waiting:true,scheduledStartAt:null,financiallyEligible:!blocked,refundBlocked:blocked,canSwitchToAiSelfStudy:!blocked},
        {enrollmentId:'started',programId:'q',programTitle:'برنامج بدأ',title:'دفعة نشطة',status:'STARTED',scheduledStartAt:null,activatedAt:'2026-12-26T10:00:00Z',refundBlocked:false},
      ]}})
      if(u.pathname==='/api/my/learning-waiting-requests'&&route.request().method()==='GET')return route.fulfill({json:{requests:[]}})
      if(route.request().method()!=='GET')writes++
      return route.abort()
    })
    await page.setViewportSize({width:390,height:800})
    await page.goto(origin)
    await expect(page.getByText('يوجد طلب استرداد سارٍ لهذا البرنامج',{exact:false})).toBeVisible()
    await expect(page.getByText('المتطلبات المالية غير مستوفاة حاليًا',{exact:true})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي'})).toHaveCount(0)
    await expect(page.getByText('بداية الدراسة الفعلية:',{exact:false})).toBeVisible()
    await page.getByRole('button',{name:'طلب تأجيل أو انتقال أو إلغاء'}).click()
    await expect(page.getByText('ترسل الطلب للإدارة للمراجعة فقط.',{exact:false})).toBeVisible()
    await expect(page.getByLabel('نوع الطلب')).toBeVisible()
    blocked=false
    await page.getByRole('button',{name:'تحديث',exact:true}).click()
    await expect(page.getByText('يوجد طلب استرداد سارٍ لهذا البرنامج',{exact:false})).toHaveCount(0)
    await expect(page.getByText('المتطلبات المالية مستوفاة',{exact:true})).toBeVisible()
    await expect(page.getByRole('button',{name:'التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي'})).toBeEnabled()
    await expect(page.getByText('بداية الدراسة الفعلية:',{exact:false})).toBeVisible()
    expect(writes).toBe(0)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

test('isolated flexible learning workspaces explain a blocked legacy choice without restoring its controls',async({page})=>{
  const dir=mkdtempSync(join(process.cwd(),'.legacy-refund-notice-'))
  const origin='http://legacy-refund-notice.test'
  const candidate={id:'a',programId:'p',programTitle:'برنامج الاختيار القديم'}
  let blocked=true,writes=0
  try {
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {StudentLearningCohorts} from '@/components/aact/StudentLearningCohorts'
createRoot(document.getElementById('root')).render(<StudentLearningCohorts programId="p"/>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    const script=readFileSync(output,'utf8')
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script></html>'})
      if(u.pathname==='/app.js')return route.fulfill({contentType:'application/javascript',body:script})
      if(u.pathname==='/api/my/learning-cohorts')return route.fulfill({json:{cohorts:[],legacyStudyChoices:blocked?[]:[candidate],blockedLegacyStudyChoices:blocked?[candidate,{id:'other',programId:'q',programTitle:'برنامج آخر'}]:[]}})
      if(route.request().method()!=='GET')writes++
      return route.abort()
    })
    await page.setViewportSize({width:390,height:800})
    await page.goto(origin)
    await expect(page.getByText('يوجد طلب استرداد سارٍ لهذا البرنامج',{exact:false})).toBeVisible()
    await expect(page.getByText('برنامج الاختيار القديم',{exact:false})).toBeVisible()
    await expect(page.getByText('برنامج آخر',{exact:false})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'متابعة الدراسة بالذكاء الاصطناعي'})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'الدراسة بمحاضر بشري'})).toHaveCount(0)
    blocked=false
    await page.getByRole('button',{name:'تحديث',exact:true}).click()
    await expect(page.getByText('يوجد طلب استرداد سارٍ لهذا البرنامج',{exact:false})).toHaveCount(0)
    await expect(page.getByRole('button',{name:'متابعة الدراسة بالذكاء الاصطناعي'})).toBeEnabled()
    await expect(page.getByRole('button',{name:'الدراسة بمحاضر بشري'})).toBeEnabled()
    expect(writes).toBe(0)
  }finally{rmSync(dir,{recursive:true,force:true})}
})

// Run only beside a disposable Next server with local uploads and no mail provider.
test('local Next admission recovers a committed response from the official tracking record', async ({ page, baseURL, browser }) => {
  test.skip(process.env.ADMISSION_LOCAL_JOURNEY !== '1')
  test.setTimeout(180000)
  const origin = 'http://127.0.0.1:3497'
  const url = process.env.ACADEMY_AUDIT_TEST_DB
  if (!url || !/^postgresql:\/\/\w+@127\.0\.0\.1:\d+\/academy_audit\w*$/.test(url) ||
      process.env.DATABASE_URL !== url || process.env.DIRECT_URL !== url ||
      process.env.NEXT_PUBLIC_APP_URL !== origin || baseURL !== origin || process.env.AACT_ALLOW_LOCAL_UPLOADS !== 'true')
    throw Error('Use an isolated local academy_audit fixture')
  const { PrismaClient } = await import('@prisma/client')
  const { createHash, randomUUID } = await import('node:crypto')
  const db = new PrismaClient({ datasources: { db: { url } } })
  const owner = randomUUID(), other = randomUUID(), programId = randomUUID()
  const email = owner + '@example.test'
  const peer = await browser.newContext()
  const api = origin + '/api/admissions'
  const file = { name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic document') }
  try {
    if (await db.user.count() || await db.setting.count() || process.env.SMTP_HOST || process.env.AACT_S3_ENDPOINT)
      throw Error('Expected empty fixture database without external providers')
    for (const [id, context] of [[owner, page.context()], [other, peer]] as const) {
      const token = randomUUID()
      await db.user.create({ data: {
        id, name: 'طالب اختبار محلي', email: id + '@example.test', role: 'STUDENT', status: 'ACTIVE',
        password: 'disabled', emailVerifiedAt: new Date(),
      } })
      await db.session.create({ data: { userId: id, token: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3600000) } })
      await context.addCookies([{ name: 'aact_session', url: origin, value: token, httpOnly: true }])
    }
    await db.program.create({ data: {
      id: programId, slug: programId, titleAr: 'برنامج اختبار محلي', category: 'DIPLOMA', description: 'Synthetic',
      registrationStatus: 'OPEN', admissionRules: { requiredDocuments: ['PHOTO', 'ID'] },
    } })
    const stage = await page.request.post(api, { multipart: {
      fullName: 'طالب اختبار محلي', email, programId, program: 'برنامج اختبار محلي', country: 'الأردن',
      phone: '+15550101010', birthDate: '1995-01-01', nationalId: 'AUDIT-123456', education: 'HIGH_SCHOOL',
      acknowledged: 'true', stagedUpload: 'true', doc_PHOTO: file,
    } })
    expect(stage.status()).toBe(200)
    const { applicationId, reference } = await stage.json()
    const record = async () => (await (await page.request.get(api + '?mine=1')).json()).applications
    const expectNoStudyOrSupervisor = async () => {
      expect((await page.request.get(origin + '/api/progress', { params: { programId } })).status()).toBe(403)
      const call = await page.request.post(origin + '/api/supervisor/voice-call', {
        data: { action: 'create', admissionId: applicationId },
      })
      expect(call.status()).toBe(400)
      expect((await call.json()).error).toContain('لا يوجد مشرف بشري')
      expect(await db.supervisorVoiceCall.count({ where: { admissionId: applicationId } })).toBe(0)
    }
    await expectNoStudyOrSupervisor()
    expect(await record()).toMatchObject([{ id: applicationId, status: 'UPLOADING_DOCUMENTS', missingDocs: [{ type: 'ID' }] }])
    const campus = await (await page.request.get(origin + '/api/campus/context')).json()
    expect(campus.cards).toContainEqual(expect.objectContaining({
      programId, desk: 'admissions-officer', detail: expect.stringMatching(/رفع المستندات.*الوثائق الناقصة: .*الهوية/),
    }))
    expect(campus.programs).toEqual([expect.objectContaining({ id: programId, applicantOnly: true, supervisor: null })])
    expect((await (await peer.request.get(api + '?mine=1')).json()).applications).toEqual([])
    const publicView = await (await peer.request.get(api, { params: { ref: reference, email, phoneLast4: '1010' } })).json()
    expect(publicView).toMatchObject({ verified: false, application: { publicTracking: true, payments: [], documents: [] } })
    expect(JSON.stringify(publicView)).not.toContain(email)
    expect(JSON.stringify(publicView)).not.toContain(applicationId)
    expect((await peer.request.post(api + '/files', { multipart: { applicationId, docType: 'ID', file } })).status()).toBe(403)
    const data = { applicationId, reference, resume: true }
    expect((await peer.request.post(api + '/finalize', { data })).status()).toBe(403)
    expect((await page.request.post(api + '/finalize', { data })).status()).toBe(400)
    expect(await db.payment.count({ where: { admissionId: applicationId } })).toBe(0)

    let lost = false, uploads = 0
    await page.routeWebSocket('**/_next/webpack-hmr**', () => {})
    await page.route('**/*', async route => {
      const req = route.request()
      if (new URL(req.url()).origin !== origin) return route.abort()
      if (req.url() === api + '/files') uploads++
      if (req.url() === api + '/finalize' && !lost) {
        const response = await route.fetch()
        expect(response.status()).toBe(200)
        lost = true
        return route.abort()
      }
      return route.continue()
    })
    await page.goto(origin + '/apply?tab=track', { waitUntil: 'domcontentloaded' })
    await expect(page.getByPlaceholder('AACT-2026-...')).toHaveValue(reference, { timeout: 60000 })
    await page.getByRole('button', { name: 'بحث', exact: true }).click()
    const recovery = page.getByRole('region', { name: 'استكمال مستندات الطلب' })
    await expect(recovery.getByLabel(/الهوية/)).toBeVisible({ timeout: 60000 })
    await expect(recovery.getByLabel(/صورة شخصية/)).toHaveCount(0)
    await recovery.getByLabel(/الهوية/).setInputFiles(file)
    await recovery.getByRole('button', { name: 'إكمال تقديم الطلب' }).click()
    await expect.poll(() => lost, { timeout: 30000 }).toBe(true)
    await expect(recovery).toHaveCount(0)
    const retry = await page.request.post(api + '/finalize', { data })
    expect(retry.status()).toBe(200)
    const { invoice } = await retry.json()
    await expect(page.getByText(invoice.invoiceNo, { exact: true }).first()).toBeVisible()
    expect(uploads).toBe(1)
    expect(await record()).toMatchObject([{ id: applicationId, status: 'AWAITING_FEE', missingDocs: [] }])
    expect(await db.payment.findMany({ where: { admissionId: applicationId } })).toMatchObject([
      { purpose: 'APPLICATION_FEE', invoiceNo: invoice.invoiceNo, status: 'UNPAID' },
    ])
    expect(await db.auditLog.count({ where: { entityId: applicationId, action: 'SUBMIT_ADMISSION' } })).toBe(1)
    expect(await db.enrollment.count({ where: { userId: owner } })).toBe(0)
    expect(await db.emailLog.count({ where: { to: email, status: { not: 'SKIPPED' } } })).toBe(0)
    await expectNoStudyOrSupervisor()
  } finally {
    await peer.close()
    const files = await db.admissionDocument.findMany({ where: { admission: { userId: owner }, storageProvider: 'local' } })
    for (const { storageKey } of files) {
      if (storageKey && /^admissions\/[a-z0-9/-]+-sample\.txt$/i.test(storageKey)) {
        // Standalone runs under its own cwd while local development uses the repository root.
        for (const root of [process.cwd(), join(process.cwd(), '.next', 'standalone')])
          rmSync(join(root, '.data', 'private-uploads', storageKey), { force: true })
      }
    }
    await db.emailLog.deleteMany({ where: { to: email } })
    await db.payment.deleteMany({ where: { userId: owner } })
    await db.notification.deleteMany({ where: { userId: owner } })
    await db.auditLog.deleteMany({ where: { actorId: owner } })
    await db.admissionApplication.deleteMany({ where: { userId: owner } })
    await db.user.deleteMany({ where: { id: { in: [owner, other] } } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.$disconnect()
  }
})
