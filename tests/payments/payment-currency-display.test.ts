/// <reference types="bun-types" />
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { webkit, type Browser, type Page } from 'playwright'

type Row = { id: string; invoiceNo: string; purpose: string; description: string; amount: number; currency?: string | null; status: string; method?: string; createdAt: string; admissionId?: string; waiverStatus?: string; waiverCodes?: {status: string}[]; receiptNo?: string }
type Plan = { admissionId: string; reference: string; program: string; totalTuition: number; paidTuition: number; remainingTuition: number; halfRequired: number; finalRequired: number; firstSemesterAllowed: boolean; secondSemesterAllowed: boolean; appealStatus: string | null; appealId: string | null; approvedInitialAmount: number; canRequestInstallmentAppeal?: boolean }
const payment = (id: string, currency: string | null | undefined, amount: number, status = 'PAID', extra: Partial<Row> = {}): Row => ({ id, invoiceNo: `INV-${id}`, description: `فاتورة ${id}`, purpose: 'OTHER', currency, amount, status, createdAt: '2026-12-01T00:00:00Z', receiptNo: status === 'PAID' ? `REC-${id}` : undefined, ...extra })
const plan = (id: string, remaining: number): Plan => ({ admissionId: id, reference: `REF-${id}`, program: `برنامج ${id}`, totalTuition: 500, paidTuition: 500 - remaining, remainingTuition: remaining, halfRequired: 250, finalRequired: 500, firstSemesterAllowed: true, secondSemesterAllowed: false, appealStatus: 'APPROVED', appealId: `app-${id}`, approvedInitialAmount: 200 })

// Stub unrelated children/controls to avoid loading any network or sensitive
// workflows. The actual PaymentsTab, hooks, amounts, filters and layout render
// in a real local WebKit document via React, not a replacement component.
const mockSources: Record<string, string> = {
  'next/navigation': 'export const useRouter=()=>({refresh(){throw Error("Unexpected refresh")}})',
  '@/lib/store': `export const getToken=()=>{throw Error('No real token')}; export async function api(url, options){
    globalThis.__calls.push([url,options?.method||'GET']);
    if(options?.method && options.method!=='GET') throw Error('Mutating request blocked');
    if(url==='/api/payments/config') return {mode:'LIVE', methods:[{id:'DIRECT_PAYMENT',label:'دفع مباشر',enabled:true,configured:true,kind:'manual'},{id:'USDT',label:'USDT',enabled:true,configured:true,kind:'manual'}],sandboxAllowed:false,usdt:{configured:true,network:'BINANCE_PAY',instructions:'Synthetic instructions',binancePayUserId:'fixture-user'}};
    if(url.startsWith('/api/payments?')) return globalThis.__scenario;
    throw Error('Unexpected API '+url);
  }`,
  '@/hooks/use-toast': 'const toast=()=>{}; export const useToast=()=>({toast})',
  '@/components/aact/CertificateDialog': 'export const CertificateDialog=()=>null',
  '@/components/aact/StudentThesisTab': 'export const StudentThesisTab=()=>null',
  '@/components/aact/ScholarshipCampaigns': 'export const ScholarshipCampaignsCard=()=>null',
  '@/components/aact/StudentRefundHistoryCard': 'export const StudentRefundHistoryCard=()=>null',
  '@/components/ui/card': `import React from 'react'; export const Card=props=>React.createElement('article',props); export const CardContent=props=>React.createElement('div',props)`,
  '@/components/ui/button': `import React from 'react'; export const Button=({variant,size,...props})=>React.createElement('button',props)`,
  '@/components/ui/badge': `import React from 'react'; export const Badge=({variant,...props})=>React.createElement('span',props)`,
  '@/components/ui/input': `import React from 'react'; export const Input=props=>React.createElement('input',props)`,
  '@/components/ui/label': `import React from 'react'; export const Label=props=>React.createElement('label',props)`,
  '@/components/ui/textarea': `import React from 'react'; export const Textarea=props=>React.createElement('textarea',props)`,
  '@/components/ui/select': `import React from 'react'; export const Select=({children})=>React.createElement('div',null,children); export const SelectContent=Select, SelectItem=Select, SelectTrigger=Select, SelectValue=()=>null`,
  '@/components/ui/dialog': `import React from 'react'; export const Dialog=({open,children})=>open?React.createElement('section',{role:'dialog'},children):null; export const DialogContent=props=>React.createElement('div',props); export const DialogHeader=DialogContent, DialogDescription=DialogContent, DialogTitle=DialogContent`,
}
let browser: Browser
let script: string
beforeAll(async () => {
  const project = resolve(import.meta.dir, '../..')
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, 'payment-currency-display.fixture.tsx')],
    target: 'browser', format: 'iife', tsconfig: resolve(project, 'tsconfig.json'),
    plugins: [{ name: 'offline-payment-mocks', setup(build) {
      build.onResolve({ filter: /^(next\/navigation|@\/)/ }, ({ path }) => path in mockSources ? { path, namespace: 'fixture' } : undefined)
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({path}) => ({ contents: mockSources[path], loader: 'js', resolveDir: project }))
    } }],
  })
  if (!built.success) throw Error(built.logs.map(String).join('\n'))
  script = await built.outputs[0].text()
  browser = await webkit.launch({headless: true})
}, 20000)
afterAll(async () => { await browser?.close() })

async function scenario(payments: Row[], tuitionPlans: Plan[], check:(page: Page)=>Promise<void>, disableCurrencyInventory=false) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
  const requests: string[] = []
  const errors: string[] = []
  await context.route('**/*', async route => { requests.push(route.request().url()); await route.abort() })
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  try {
    await page.setContent('<main id="root"></main>')
    await page.evaluate(data => {
      const w = globalThis as typeof globalThis & { __scenario: unknown; __calls: unknown[] }
      w.__scenario = {payments:data.payments,tuitionPlans:data.tuitionPlans}; w.__calls = []
      if(data.disableCurrencyInventory) Object.defineProperty(Intl, 'supportedValuesOf', {value:undefined,configurable:true})
    }, {payments,tuitionPlans,disableCurrencyInventory})
    await page.addScriptTag({content: script})
    await page.getByText('عدد الفواتير', {exact:true}).waitFor({timeout:5000})
    await check(page)
    const calls = await page.evaluate(() => (globalThis as typeof globalThis & {__calls: unknown[]}).__calls)
    expect(calls).toEqual([['/api/payments/config','GET'], ['/api/payments?','GET']])
    expect(requests).toEqual([])
    expect(errors).toEqual([])
  } finally { await context.close() }
}
const summary = (page: Page, title: string) => page.getByText(title, {exact:true}).locator('..').innerText()
const invoice = (page: Page, id: string) => page.locator(`[data-waiver-invoice="INV-${id}"]`)

describe('Payment currency display from actual local rendered component', () => {
  test('EUR-only paid invoice, summary and receipt use recorded currency', async () => {
    await scenario([payment('eur','EUR',100)], [], async page => {
      expect(await invoice(page,'eur').innerText()).toContain('100 EUR')
      expect(await summary(page,'إجمالي المسدد')).toContain('100 EUR')
      expect(await summary(page,'إجمالي المسدد')).not.toContain('100$')
      await invoice(page,'eur').getByText('الإيصال',{exact:true}).click()
      expect(await page.getByRole('dialog').innerText()).toContain('100 EUR')
    })
  })
  test('mixed paid and unpaid currencies never form a combined amount', async () => {
    await scenario([payment('a','EUR',75),payment('b','EUR',25),payment('c','USD',50),payment('d','GBP',30,'UNPAID'),payment('e','USD',20,'UNPAID')], [], async page => {
      const paid=await summary(page,'إجمالي المسدد'), due=await summary(page,'مستحق السداد')
      expect(paid).toContain('100 EUR'); expect(paid).toContain('50$'); expect(paid).not.toContain('150$')
      expect(due).toContain('30 GBP'); expect(due).toContain('20$'); expect(due).not.toContain('50$')
      expect(await summary(page,'عدد الفواتير')).toContain('5')
    })
  })
  test('USD-only keeps nominal sums, rounding, and paid / unpaid filters', async () => {
    await scenario([payment('paid-a','USD',10.125),payment('paid-b','USD',20.12),payment('due-a','USD',50.25,'UNPAID'),payment('due-b','USD',0.125,'UNPAID'),payment('waived','USD',100,'WAIVED')], [], async page => {
      const paid=await summary(page,'إجمالي المسدد'), due=await summary(page,'مستحق السداد')
      expect(paid).toContain('30.25$'); expect(due).toContain('50.38$')
      expect(paid).not.toContain('100$'); expect(due).not.toContain('100$')
      expect(await invoice(page,'paid-a').innerText()).toContain('10.13$')
      expect(await summary(page,'عدد الفواتير')).toContain('5')
    })
  })
  test('unpaid USD invoices retain the official zero-paid subtotal and invoice count', async () => {
    await scenario([payment('usd-a','USD',100.25,'UNPAID'),payment('usd-b','USD',151.25,'UNPAID')], [], async page => {
      const titles=['مستحق السداد','إجمالي المسدد','عدد الفواتير']
      const firstLines=await Promise.all(titles.map(async title=>(await summary(page,title)).split('\n')[0]))
      expect(firstLines).toEqual(['251.5$','0$','2'])
    })
  })
  test('a paid-only known currency produces the same currency zero due, not a default dollar', async () => {
    for (const [currency,zero] of [['USD','0$'],['EUR','0 EUR']] as const) {
      await scenario([payment('paid-only',currency,100)], [], async page => {
        expect((await summary(page,'مستحق السداد')).split('\n')[0]).toBe(zero)
      })
    }
  })
  test('mixed or unverified invoice currency cannot label the empty opposite subtotal', async () => {
    const sources=[['USD','EUR'],['USD',undefined],['EUR','ZZZ']] as const
    for(const [one,two] of sources){
      await scenario([payment('only-a',one,30,'UNPAID'),payment('only-b',two,20,'UNPAID')],[],async page=>{
        expect((await summary(page,'إجمالي المسدد')).split('\n')[0]).toBe('0')
      })
      await scenario([payment('only-a',one,30),payment('only-b',two,20)],[],async page=>{
        expect((await summary(page,'مستحق السداد')).split('\n')[0]).toBe('0')
      })
    }
  })
  test('empty records do not imply any currency', async () => {
    await scenario([], [], async page => {
      for(const title of ['إجمالي المسدد','مستحق السداد']) {
        const text=await summary(page,title); expect(text).toContain('0'); expect(text).not.toContain('$')
      }
      expect(await summary(page,'عدد الفواتير')).toContain('0')
    })
  })
  test('unknown currency remains individual and has no assumed dollar label', async () => {
    await scenario([payment('missing',undefined,15),payment('invalid','',25),payment('known','USD',10)], [], async page => {
      const paid=await summary(page,'إجمالي المسدد')
      expect(paid).toContain('15'); expect(paid).toContain('25'); expect(paid).toContain('العملة غير محددة'); expect(paid).toContain('10$')
      expect(paid).not.toContain('40'); expect(paid).not.toContain('50$'); expect(paid.match(/العملة غير محددة/g)).toHaveLength(2)
      for(const id of ['missing','invalid']) { const row=await invoice(page,id).innerText(); expect(row).toContain('العملة غير محددة'); expect(row).not.toContain('$') }
    })
  })
  test('repeated unsupported codes remain individually unverified, never combined', async () => {
    await scenario([payment('z1','ZZZ',11),payment('z2','ZZZ',22),payment('f1','FOO',14),payment('f2','FOO',25),payment('none','XXX',18),payment('test','XTS',19),payment('known','GBP',50)], [], async page => {
      const paid=await summary(page,'إجمالي المسدد')
      expect(paid).toContain('50 GBP')
      for(const [id,amount] of [['z1',11],['z2',22],['f1',14],['f2',25],['none',18],['test',19]] as const) {
        const row=await invoice(page,id).innerText()
        expect(row).toContain(String(amount)); expect(row).toContain('العملة غير موثقة')
        expect(paid).toContain(String(amount))
      }
      expect(paid.match(/العملة غير موثقة/g)).toHaveLength(6)
      expect(paid).not.toContain('33 ZZZ'); expect(paid).not.toContain('39 FOO')
    })
  })
  test('without a runtime currency inventory, only explicitly known Academy USD is retained', async () => {
    await scenario([payment('usd','USD',12),payment('e1','EUR',13),payment('e2','EUR',16)], [], async page => {
      const paid=await summary(page,'إجمالي المسدد')
      expect(paid).toContain('12$'); expect(paid).toContain('13'); expect(paid).toContain('16')
      expect(paid.match(/العملة غير موثقة/g)).toHaveLength(2)
      expect(paid).not.toContain('29 EUR')
    }, true)
  })
  test('plan-only remaining balance has no misleading bare-zero invoice subtotal', async () => {
    await scenario([], [plan('only-plan',200)], async page => {
      const due=page.getByText('مستحق السداد',{exact:true}).locator('..')
      expect(await due.innerText()).toContain('متبقي خطة الرسوم — برنامج only-plan: 200')
      expect(await due.innerText()).toContain('العملة غير محددة')
      expect(await due.getByText('0',{exact:true}).count()).toBe(0)
    })
  })
  test('unchanged checkout, proof, USDT and appeal display controls stay bound to their own invoice or plan', async () => {
    const appealPlan={...plan('appeal',250),appealStatus:null,appealId:null,canRequestInstallmentAppeal:true}
    await scenario([payment('checkout','USD',42,'UNPAID'),payment('usdt','USD',88,'UNPAID',{method:'USDT'}),payment('direct','USD',63,'UNPAID',{method:'DIRECT_PAYMENT'})], [appealPlan], async page => {
      await invoice(page,'checkout').getByText('ادفع الآن',{exact:true}).click()
      const dialog=page.getByRole('dialog')
      expect(await dialog.innerText()).toContain('فاتورة checkout — المبلغ 42$')
      expect(await dialog.innerText()).toContain('اختيار الدفع المباشر وإبلاغ الإدارة')
      expect(await dialog.innerText()).toContain('تعليمات الدفع المباشر')
      // No confirmation, navigation or actual payment request.
    })
    await scenario([payment('usdt','USD',88,'UNPAID',{method:'USDT'}),payment('direct','USD',63,'UNPAID',{method:'DIRECT_PAYMENT'})], [appealPlan], async page => {
      expect(await invoice(page,'direct').getByPlaceholder('المبلغ المحوّل ($)').inputValue()).toBe('63')
      expect(await invoice(page,'usdt').getByPlaceholder('المبلغ المحوّل ($)').inputValue()).toBe('88')
      expect(await invoice(page,'usdt').getByPlaceholder('رقم عملية Binance Pay أو TX Hash').count()).toBe(1)
      await page.getByText('طلب تقسيط الرسوم',{exact:true}).click()
      expect(await page.getByPlaceholder('المبلغ الذي تستطيع دفعه الآن').inputValue()).toBe('63')
      expect(await page.getByText('إرسال الالتماس',{exact:true}).count()).toBe(1)
      await invoice(page,'usdt').getByText('عرض تعليمات الدفع',{exact:true}).click()
      const dialog=page.getByRole('dialog')
      expect(await dialog.innerText()).toContain('فاتورة usdt — المبلغ 88$')
      expect(await dialog.innerText()).toContain('تسجيل اختيار USDT وإبلاغ الإدارة')
      expect(await dialog.innerText()).toContain('تعليمات الدفع عبر USDT / Binance Pay')
      // Only open dialogs, never press payment/proof/appeal submit.
    })
  })
  test('approved plan excludes duplicate tuition due except active waiver and keeps each plan balance separate', async () => {
    await scenario([
      payment('hidden','USD',400,'UNPAID',{admissionId:'plan-a',purpose:'TUITION'}),
      payment('installment','USD',100,'UNPAID',{admissionId:'plan-a',purpose:'TUITION_INSTALLMENT'}),
      payment('waiver','EUR',20,'UNPAID',{admissionId:'plan-a',purpose:'TUITION',waiverStatus:'REQUESTED'}),
      payment('issued','EUR',5,'UNPAID',{admissionId:'plan-a',purpose:'TUITION_INSTALLMENT',waiverCodes:[{status:'ISSUED'}]}),
      payment('waived','USD',70,'WAIVED'),
      payment('other','USD',10.126,'UNPAID'),
      payment('paid','USD',12.345,'PAID'),
    ], [plan('plan-a',300),plan('plan-b',150)], async page => {
      const due=await summary(page,'مستحق السداد'), paid=await summary(page,'إجمالي المسدد')
      expect(due).toContain('25 EUR'); expect(due).toContain('10.13$'); expect(due).toContain('300'); expect(due).toContain('150'); expect(due).toContain('العملة غير محددة')
      expect(due).not.toContain('450$'); expect(due).not.toContain('480.13$'); expect(due).not.toContain('400$'); expect(due).not.toContain('100$')
      expect(paid).toContain('12.35$'); expect(paid).not.toContain('70$')
      expect(await invoice(page,'hidden').count()).toBe(0)
      expect(await invoice(page,'installment').count()).toBe(1)
      expect(await invoice(page,'waiver').innerText()).toContain('لديك كود إعفاء من الإدارة؟')
      expect(await invoice(page,'issued').innerText()).toContain('لديك كود إعفاء من الإدارة؟')
      expect(await invoice(page,'waived').innerText()).toContain('معفاة من الإدارة')
      expect(await page.getByText('خطة الرسوم الدراسية — برنامج plan-a',{exact:true}).count()).toBe(1)
      expect(await page.getByText('تقسيط معتمد',{exact:true}).count()).toBe(2)
      const planCard=page.getByText('خطة الرسوم الدراسية — برنامج plan-a',{exact:true}).locator('../..').locator('../..')
      expect(await planCard.innerText()).toContain('المسدد/المعفى 200$ من أصل 500$ — المتبقي 300$')
      expect(await summary(page,'عدد الفواتير')).toContain('6')
    })
  })
})
