import { test, expect, type Page, type Response, type Locator, type Frame } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const origin = 'http://127.0.0.1:3247'
const database = 'postgresql://finance_inside@127.0.0.1:55497/finance_inside_fixture'
const db = new PrismaClient({ datasources: { db: { url: database } } })
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const pending = 'إثبات الدفع قيد مراجعة الإدارة'
const service = 'dialog[data-campus-window="service"]'
const press = (el: Locator) => test.info().project.use.hasTouch ? el.tap() : el.click()
const api = (path: string) => (res: Response) => new URL(res.url()).pathname === path
// Keep business acceptance inside the original 30s budget. Diagnostic step
// screenshots are optional: Chromium hit the test deadline in late checks
// and in a screenshot after real API transitions. Failure screenshots remain enabled.
const snap = async (page: Page, name: string) => {
  console.log('finance-stage', JSON.stringify({ name, project: test.info().project.name, at: Date.now() }))
  if (process.env.FINANCE_INSIDE_CAPTURE_STEPS === '1') await page.screenshot({ path: test.info().outputPath(name + '.png') })
}
// Synthetic phone fixture only. Do not record DOM text, account identifiers or URLs.
async function watchOwnerTab(page: Page) {
  return page.evaluateHandle(() => {
    const nodes = new WeakMap<Element, number>()
    let next = 0
    const id = (el: Element | null) => {
      if (!el) return 0
      if (!nodes.has(el)) nodes.set(el, ++next)
      return nodes.get(el)
    }
    const rows: unknown[] = []
    const options = () => document.querySelector('[data-campus-conversation] [data-tab="options"]')
    const label = (el: Element | null) => {
      const tab = el?.closest('[data-tab]')
      return tab ? (tab.matches('[data-tab="options"]') ? 'options' : 'other-tab') : el?.tagName
    }
    let previous = ''
    function record(kind: string, event?: Event) {
      const tab = options()
      const rect = tab?.getBoundingClientRect()
      const state = {
        tab: id(tab), list: id(tab?.parentElement ?? null), selected: tab?.getAttribute('aria-selected'),
        box: rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round),
        tasks: !!document.querySelector('[data-campus-conversation] [aria-label="مهامك هنا"]'),
      }
      const signature = JSON.stringify(state)
      if (kind === 'layout' && previous === signature) return
      previous = signature
      const el = event?.target instanceof Element ? event.target : null
      const point = event instanceof MouseEvent ? event : undefined
      const hit = point && document.elementFromPoint(point.clientX, point.clientY)
      if (rows.length >= 100) rows.shift()
      rows.push({ at: Date.now(), kind, ...state, target: label(el), targetId: id(el),
        x: point?.clientX, y: point?.clientY, hit: label(hit ?? null), trusted: event?.isTrusted })
    }
    const listener = (event: Event) => record(event.type, event)
    const types = ['pointerdown', 'pointerup', 'pointercancel', 'click', 'visibilitychange']
    for (const type of types) document.addEventListener(type, listener, true)
    let frame = 0
    function sample() {
      record('layout')
      frame = requestAnimationFrame(sample)
    }
    sample()
    return () => {
      cancelAnimationFrame(frame)
      for (const type of types) document.removeEventListener(type, listener, true)
      record('end')
      return rows
    }
  })
}

// Valid, synthetic PNG receipt. It exercises the same native multipart upload,
// signature, byte-for-byte storage and checksum assertions without a GPU capture.
const syntheticReceipt = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAaklEQVR4nGP8//8/Ay0BE01NZ2BgYIFQ4v4pVDf65cY5DPTzAbKdlAPk8KC5D0YtGLWAcsCCVZS8jI01Gw2QD6iVpRmGQyQP+lREMLZGU9EIsIDkVERq9IymIoIAxQe0aN/R3AeMQ751DQDHvRy3Xzv88wAAAABJRU5ErkJggg==', 'base64')

test.beforeAll(async ({ baseURL }) => {
  expect([baseURL, process.env.NEXT_PUBLIC_APP_URL, process.env.DATABASE_URL, process.env.DIRECT_URL])
    .toEqual([origin, origin, database, database])
  expect(process.env.FINANCE_INSIDE_LOCAL).toBe('1')
  expect(process.env.AACT_ALLOW_LOCAL_UPLOADS).toBe('true')
  expect(process.env.AI_AUTO_MODE_ENABLED).toBe('false')
  for (const key of ['SMTP_HOST', 'AACT_S3_ENDPOINT', 'AACT_S3_ACCESS_KEY_ID', 'AACT_S3_SECRET_ACCESS_KEY', 'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'OPENAI_API_KEY', 'GEMINI_API_KEY']) {
    expect(process.env[key], 'No external credential: ' + key).toBeFalsy()
  }
  const [identity] = await db.$queryRaw<{ database: string; username: string }[]>`SELECT current_database() AS database, current_user AS username`
  expect(identity).toEqual({ database: 'finance_inside_fixture', username: 'finance_inside' })
  expect(await db.user.count({ where: { OR: [{ role: { not: 'STUDENT' } }, { NOT: { email: { endsWith: '@example.invalid' } } }] } })).toBe(0)
})
test.afterAll(async () => { await db.$disconnect() })

async function actor(name: string) {
  const token = randomUUID()
  const user = await db.user.create({
    data: {
      name, role: 'STUDENT', status: 'ACTIVE', email: randomUUID() + '@example.invalid', password: randomUUID(),
      emailVerifiedAt: new Date(), sessions: { create: { token: hash(token), expiresAt: new Date(Date.now() + 3600000) } },
    }
  })
  return { user, login: (page: Page) => page.context().addCookies([{ url: origin, name: 'aact_session', value: token, httpOnly: true }]) }
}

async function invoice(user: Awaited<ReturnType<typeof actor>>['user'], titleAr: string, invoiceNo: string, age: number) {
  const program = await db.program.create({
    data: {
      titleAr, slug: randomUUID(), category: 'DIPLOMA', description: 'برنامج محلي', semestersCount: 1,
      academicApproved: true, academicReadinessStatus: 'APPROVED', price: 125.75,
    }
  })
  const enrollment = await db.enrollment.create({
    data: {
      userId: user.id, programId: program.id, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', academicStartedAt: new Date(Date.now() - 60000),
    }
  })
  const row = await db.payment.create({
    data: {
      userId: user.id, payerEmail: user.email, enrollmentId: enrollment.id, invoiceNo, purpose: 'TUITION', description: 'رسوم ' + titleAr,
      method: 'DIRECT_PAYMENT', amount: 125.75, amountCents: 12575, status: 'UNPAID', createdAt: new Date(Date.now() - age),
    }
  })
  return { row, program, enrollment }
}

// The student intentionally selects the older of two equal-priced invoices.
// Test the office selection and the embedded return, never navigate to the counter directly.
for (const mode of ['acknowledged', 'lost-response', 'close-before-ack'] as const) {
  test('campus finance: ' + mode, async ({ page, context }, info) => {
    const tag = 'FX-' + randomUUID().slice(0, 8)
    const first = await actor('طالبة المختبر')
    const next = await actor('طالب مستقل')
    const target = await invoice(first.user, 'إدارة المشاريع التطبيقية', tag + '-B', 90000)
    const sibling = await invoice(first.user, 'إدارة المشاريع المهنية', tag + '-A', 30000)
    const other = await invoice(next.user, 'سجل منفصل', tag + '-Z', 10000)
    const number = target.row.invoiceNo
    const ids = [first.user.id, next.user.id]
    const ledger = () => db.payment.findMany({
      where: { userId: { in: ids } }, orderBy: { invoiceNo: 'asc' },
      select: {
        id: true, userId: true, invoiceNo: true, amount: true, amountCents: true, status: true, method: true, enrollmentId: true,
        receiptNo: true, paidAt: true, paidViaWebhook: true, providerRef: true, waivedAmountCents: true
      }
    })
    const before = await ledger()
    expect(before).toHaveLength(3)
    const proofs = () => db.paymentProof.findMany({ where: { payment: { userId: { in: ids } } } })
    const audit = () => db.auditLog.findMany({
      where: { action: 'UPLOAD_PAYMENT_PROOF', actorId: { in: ids } },
      select: { actorId: true, entity: true, entityId: true }
    })
    const attempts: string[] = []
    const posts: number[] = []
    const trace: string[] = []
    let pages = 0
    context.on('page', () => pages++)
    await context.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname.startsWith('/api/payments')) {
        if (url.pathname === '/api/payments/proofs' && request.method() === 'POST') {
          attempts.push(request.frame().url())
        } else if (request.method() !== 'GET' || !['/api/payments', '/api/payments/config', '/api/payments/scholarship-availability'].includes(url.pathname)) {
          throw Error('Unexpected payment operation: ' + url.pathname)
        }
      } else if (url.pathname.startsWith('/api/') && !/^\/api\/(auth\/me|campus\/(context|hub|office|presence|today)|monitoring\/web-vitals)$/.test(url.pathname)) {
        return route.abort()
      }
      return route.continue()
    })
    page.on('response', res => {
      const url = new URL(res.url())
      if (api('/api/payments/proofs')(res)) posts.push(res.status())
      if (['/api/campus/context', '/api/payments', '/api/payments/proofs', '/campus/counter/payments'].includes(url.pathname)) {
        const entry = [res.request().method(), url.pathname + url.search, res.status()].join(' ')
        trace.push(entry)
        console.log('finance-http', JSON.stringify({ at: Date.now(), entry }))
      }
    })
    await first.login(page)
    const initial = page.waitForResponse(api('/api/campus/context'))
    const daily = page.waitForResponse(api('/api/campus/today'))
    await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
    const firstRead = await initial
    expect(firstRead.status()).toBe(200)
    expect(await firstRead.text()).not.toContain(other.row.invoiceNo)
    expect((await daily).status()).toBe(200)
    await press(page.getByRole('button', { name: /^مسؤولة الدفع والمنح/ }))
    const options = page.getByRole('tab', { name: 'خيارات الموظف' })
    const picker = page.getByRole('combobox', { name: 'اختر البرنامج' })
    const card = (n: string) => page.getByText('فاتورة ' + n, { exact: true }).locator('..')
    const bill = card(number)
    const choose = async (id: string) => {
      await press(options)
      await picker.selectOption(id)
      await press(options)
      await expect(picker).toHaveValue(id)
    }
    await choose(sibling.program.id)
    await expect(card(sibling.row.invoiceNo)).toBeVisible()
    await expect(bill).toHaveCount(0)
    await choose(target.program.id)
    await expect(bill).toContainText(target.program.titleAr)
    await expect(bill).toContainText('المتبقي 125.75 USD')
    await expect(bill).toContainText('غير مدفوعة')
    await expect(card(sibling.row.invoiceNo)).toHaveCount(0)
    await expect(card(other.row.invoiceNo)).toHaveCount(0)
    await bill.scrollIntoViewIfNeeded()
    await snap(page, '01-office')
    const file = { name: tag + '-receipt.png', mimeType: 'image/png', buffer: syntheticReceipt }
    const link = bill.getByRole('link', { name: 'مراجعة الفاتورة' })
    const modal = page.locator(service)
    const frame = modal.frameLocator('iframe')
    const row = frame.locator('[data-waiver-invoice="' + number + '"]')
    const panel = row.locator('[data-proof-panel]')
    const frameURL = origin + '/campus/counter/payments?invoice=' + number
    const readLedger = async (res: Response) => {
      expect(res.status()).toBe(200)
      expect(res.frame().url()).toBe(frameURL)
      expect(new URL(res.url()).searchParams.get('target')).toBe(number)
      const data = await res.json()
      expect(data.refundHistory.ownerId).toBe(first.user.id)
      expect(data.payments.map((p: { id: string }) => p.id)).toEqual([sibling.row.id, target.row.id])
      expect(JSON.stringify(data)).not.toContain(other.row.invoiceNo)
      return data.payments[1]
    }
    const open = async () => {
      await expect(link).toHaveAttribute('href', '/dashboard?tab=payments&invoice=' + number)
      const openedAt = Date.now()
      const frameEvents: { event: string; elapsedMs: number; targetUrl: boolean }[] = []
      const recordFrameEvent = (event: string, frame: Frame) => {
        if (frame !== page.mainFrame() && frameEvents.length < 20) {
          frameEvents.push({ event, elapsedMs: Date.now() - openedAt, targetUrl: frame.url() === frameURL })
        }
      }
      const onAttached = (frame: Frame) => recordFrameEvent('attached', frame)
      const onNavigated = (frame: Frame) => recordFrameEvent('navigated', frame)
      const onDetached = (frame: Frame) => recordFrameEvent('detached', frame)
      page.on('frameattached', onAttached)
      page.on('framenavigated', onNavigated)
      page.on('framedetached', onDetached)
      const read = page.waitForResponse(api('/api/payments'))
      if (mode === 'acknowledged' && !info.project.use.hasTouch) await link.press('Enter')
      else await press(link)
      await expect(modal).toHaveCount(1)
      await expect(modal.locator('iframe')).toHaveAttribute('src', frameURL.slice(origin.length))
      const ledgerResponse = await read
      const responseFrame = ledgerResponse.frame()
      const record = await readLedger(ledgerResponse)
      const ledgerReadyAt = Date.now()
      try {
        const responsePanel = responseFrame.locator('[data-waiver-invoice="' + number + '"] [data-proof-panel]')
        const currentFrame = async () => {
          await expect(modal.locator('iframe')).toHaveCount(1)
          const handle = await modal.locator('iframe').elementHandle()
          expect(await handle?.contentFrame()).toBe(responseFrame)
          expect(responseFrame.url()).toBe(frameURL)
          expect(responseFrame.isDetached()).toBe(false)
        }
        await currentFrame()
        await expect(responsePanel).toBeInViewport()
        await expect(responsePanel).toHaveCount(1)
        await currentFrame()
      } catch (failure) {
        // A successful official ledger response is not proof that WebKit has
        // rendered the selected invoice. Capture present DOM/geometry and
        // navigation state on failure without extending the assertion budget.
        const child = page.frames().find(candidate => candidate.url() === frameURL)
        const presentation = await child?.evaluate(invoice => {
          const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-waiver-invoice]'))
          const selected = cards.find(candidate => candidate.dataset.waiverInvoice === invoice)
          const proofPanel = selected?.querySelector<HTMLElement>('[data-proof-panel]')
          const rect = proofPanel?.getBoundingClientRect()
          return {
            readyState: document.readyState, invoiceCount: cards.length,
            selected: Boolean(selected), proofPanel: Boolean(proofPanel),
            rect: rect ? [rect.x, rect.y, rect.width, rect.height] : null,
            viewport: [window.innerWidth, window.innerHeight],
          }
        }, number).catch(() => null)
        // Diagnostic only: do not replace, retry, scroll or extend the assertion.
        // Compare the exact response frame with the current dialog's iframe.
        const frameHandles = await modal.locator('iframe').elementHandles().catch(() => [])
        const dialogFrames = await Promise.all(frameHandles.map(handle => handle.contentFrame().catch(() => null)))
        const nestedCount = await panel.count().catch(() => null)
        const directCount = await responseFrame.locator('[data-waiver-invoice="'+number+'"] [data-proof-panel]').count().catch(() => null)
        const outer = await modal.locator('iframe').evaluateAll(frames => frames.map(frame => {
          const rect = frame.getBoundingClientRect()
          const clipped = {
            left: Math.max(0, rect.left), top: Math.max(0, rect.top),
            right: Math.min(window.innerWidth, rect.right), bottom: Math.min(window.innerHeight, rect.bottom),
          }
          return { rect: [rect.x, rect.y, rect.width, rect.height], clipped, viewport: [window.innerWidth, window.innerHeight] }
        })).catch(() => null)
        console.log('finance-presentation-failure', JSON.stringify({
          elapsedMs: Date.now() - ledgerReadyAt,
          childFound: Boolean(child), frameCount: page.frames().length, presentation,
          ledgerElapsedMs: ledgerReadyAt - openedAt, frameEvents,
          responseFrameMatchesUrl: responseFrame.url() === frameURL,
          responseFrameDetached: responseFrame.isDetached(),
          childIsResponseFrame: child === responseFrame,
          dialogFrameCount: dialogFrames.length,
          dialogIncludesResponseFrame: dialogFrames.includes(responseFrame),
          nestedCount, directCount, outer,
        }))
        throw failure
      } finally {
        page.off('frameattached', onAttached)
        page.off('framenavigated', onNavigated)
        page.off('framedetached', onDetached)
      }
      await expect(row).toContainText(target.row.description)
      await expect(frame.locator('[data-waiver-invoice="' + other.row.invoiceNo + '"]')).toHaveCount(0)
      expect(new URL(page.url()).pathname).toBe('/campus')
      expect(pages).toBe(0)
      return record
    }
    const original = await open()
    expect(original).toMatchObject({ id: target.row.id, status: 'UNPAID', proofs: [], receiptNo: null })
    await snap(page, '02-selected')
    // Follow native Tab order from the opened service. A locator bound to the
    // expected row would silently skip a different invoice that received focus.
    if (mode === 'acknowledged') {
      let reached: string | null = null
      for (let step = 0; step < 14 && !reached; step++) {
        await page.keyboard.press('Tab')
        reached = await frame.locator('body').evaluate(body => {
          const doc = body.ownerDocument
          const el = doc.activeElement
          return doc.hasFocus() && el?.matches('[data-proof-panel] input')
            ? el.closest<HTMLElement>('[data-waiver-invoice]')?.dataset.waiverInvoice ?? null : null
        })
      }
      console.log('keyboard', JSON.stringify({ requested: number, reached }))
      await snap(page, '02-keyboard')
      expect(reached, 'First proof field after opening the selected invoice').toBe(number)
    }
    const totals = async () => {
      const labels = ['مستحق السداد', 'إجمالي المسدد', 'عدد الفواتير']
      const snapshot = await frame.locator('body').evaluate((body, labels) => labels.map(label => {
        const matches = Array.from(body.querySelectorAll('p')).filter(p => p.textContent?.trim() === label)
        return matches.length === 1 ? matches[0].parentElement?.innerText ?? null : null
      }), labels)
      expect(snapshot.every(value => typeof value === 'string'), 'all three official ledger totals rendered').toBe(true)
      return snapshot as string[]
    }
    const initialTotals = await totals()
    expect(initialTotals.map(t => t.split('\n')[0])).toEqual(['251.5$', '0$', '2'])
    const input = panel.locator('input[type=file]')
    const confirm = panel.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })
    await input.setInputFiles(file)
    await expect(panel).toContainText(file.name)
    await expect(panel).toContainText('الفاتورة ' + number)
    await press(panel.getByRole('button', { name: 'إلغاء الإثبات' }))
    await expect(confirm).toHaveCount(0)
    expect(attempts).toHaveLength(0)
    expect(await proofs()).toEqual([])
    expect(await ledger()).toEqual(before)
    await input.setInputFiles(file)
    await expect(confirm).toBeEnabled()
    await confirm.scrollIntoViewIfNeeded()
    await snap(page, '03-confirm')
    expect(attempts).toHaveLength(0)
    expect(await proofs()).toEqual([])

    // Keep the browser's native multipart body (including in WebKit). Only interrupt
    // delivery to PaymentsTab after the *real* API has answered. No fake JSON.
    const child = page.frames().find(f => f.url() === frameURL)!
    if (mode !== 'acknowledged') await child.evaluate(which => {
      const original = window.fetch
      window.fetch = Object.assign(async (url: Parameters<typeof original>[0], init?: RequestInit) => {
        if (String(url) !== '/api/payments/proofs' || init?.method !== 'POST') return original(url, init)
        window.fetch = original
        const response = await original(url, init)
        document.documentElement.dataset.receiptDelivery = which + '-' + response.status
        if (which === 'close-before-ack') return new Promise<never>(() => { })
        throw new TypeError('Response lost after commit')
      }, original)
    }, mode)
    const committed = page.waitForResponse(api('/api/payments/proofs'))
    const refreshed = mode === 'close-before-ack' ? null : page.waitForResponse(api('/api/payments'))
    await press(confirm)
    const reply = await committed
    expect(reply.status()).toBe(200)
    if (mode !== 'acknowledged') await expect(frame.locator('html')).toHaveAttribute('data-receipt-delivery', mode + '-200')
    const saved = await proofs()
    expect(saved).toHaveLength(1)
    const proof = saved[0]
    expect(proof).toMatchObject({
      paymentId: target.row.id, uploadedById: first.user.id, status: 'PENDING', reviewedAt: null,
      fileName: file.name, mimeType: file.mimeType, fileSize: file.buffer.length, declaredAmountCents: 12575, checksum: hash(file.buffer), storageProvider: 'local',
    })
    expect(proof.storageKey).toMatch(/^payment-proofs\/[a-zA-Z0-9_./-]+$/)
    expect(proof.storageKey).not.toContain('..')
    const bytes = await readFile(join('.next/standalone/.data/private-uploads', proof.storageKey))
    expect(hash(bytes)).toBe(proof.checksum)
    expect(await ledger()).toEqual(before)
    const checkSaved = async (record: Awaited<ReturnType<typeof readLedger>>) => {
      expect(record).toMatchObject({ id: target.row.id, status: 'UNPAID', receiptNo: null })
      expect(record.proofs).toHaveLength(1)
      expect(record.proofs[0]).toMatchObject({ id: proof.id, status: 'PENDING', checksum: proof.checksum, declaredAmountCents: 12575 })
      await expect(panel.getByText(pending, { exact: true })).toBeVisible()
      await Promise.all([
        expect(panel).toContainText(file.name),
        expect(confirm).toHaveCount(0),
      ])
      expect(await totals()).toEqual(initialTotals)
    }
    if (refreshed) {
      await checkSaved(await readLedger(await refreshed))
      await panel.scrollIntoViewIfNeeded()
      await snap(page, '04-reconciled')
    } else {
      await expect(confirm).toBeDisabled()
    }
    const contextRead = page.waitForResponse(api('/api/campus/context'))
    await press(modal.getByRole('button', { name: 'إغلاق والعودة للمقر' }))
    await expect(modal).toHaveCount(0)
    const refreshedContext = await contextRead
    expect(refreshedContext.status()).toBe(200)
    const data = await refreshedContext.json()
    const cards = data.cards.filter((c: { href: string }) => c.href === '/dashboard?tab=payments&invoice=' + number)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ programId: target.program.id, proofPending: true })
    expect(JSON.stringify(data)).not.toContain(other.row.invoiceNo)
    await expect(picker).toHaveValue(target.program.id)
    await expect(bill).toContainText(pending)
    await expect(bill).toContainText('المتبقي 125.75 USD')
    await expect(card(sibling.row.invoiceNo)).toHaveCount(0)
    await bill.scrollIntoViewIfNeeded()
    await snap(page, '05-return')
    await choose(sibling.program.id)
    await expect(card(sibling.row.invoiceNo)).toContainText('غير مدفوعة')
    await expect(card(sibling.row.invoiceNo)).not.toContainText(pending)
    await expect(bill).toHaveCount(0)
    await choose(target.program.id)
    await checkSaved(await open())
    await snap(page, '06-reopened')
    // Replace the session while the private invoice is still embedded.
    const observer = info.project.name === 'chromium-phone' && mode === 'close-before-ack'
      ? await watchOwnerTab(page) : null
    try {
      await next.login(page)
      const changed = page.waitForResponse(api('/api/campus/context'))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const newContext = await changed
      expect(JSON.parse(newContext.headers()['x-campus-viewer'])).toEqual([next.user.id, 'STUDENT'])
      const text = await newContext.text()
      expect(text).not.toContain(number)
      expect(text).not.toContain(sibling.row.invoiceNo)
      await expect(modal).toHaveCount(0)
      await press(page.getByRole('button', { name: /^مسؤولة الدفع والمنح/ }))
      await press(options)
      await expect(card(other.row.invoiceNo)).toBeVisible()
    } finally {
      if (observer) {
        const rows = await observer.evaluate(stop => stop()).catch(() => null)
        console.log('finance-owner-tab', JSON.stringify({ repeat: info.repeatEachIndex, rows }))
        await observer.dispose().catch(() => {})
      }
    }
    await Promise.all([
      expect(page.locator('body')).not.toContainText(number),
      expect(page.locator('body')).not.toContainText(file.name),
    ])
    await card(other.row.invoiceNo).scrollIntoViewIfNeeded()
    await snap(page, '07-owner')
    const secondLedger = page.waitForResponse(api('/api/payments'))
    await press(card(other.row.invoiceNo).getByRole('link', { name: 'مراجعة الفاتورة' }))
    const response = await secondLedger
    expect(response.status()).toBe(200)
    expect(response.frame().url()).toBe(origin + '/campus/counter/payments?invoice=' + other.row.invoiceNo)
    expect(new URL(response.url()).searchParams.get('target')).toBe(other.row.invoiceNo)
    const second = await response.json()
    expect(second.refundHistory.ownerId).toBe(next.user.id)
    expect(second.payments).toHaveLength(1)
    expect(second.payments[0]).toMatchObject({ id: other.row.id, proofs: [] })
    expect(JSON.stringify(second)).not.toContain(file.name)
    await expect(frame.locator('[data-waiver-invoice]')).toHaveCount(1)
    await expect(frame.locator('[data-waiver-invoice]')).toHaveAttribute('data-waiver-invoice', other.row.invoiceNo)
    await Promise.all([
      expect(frame.locator('body')).not.toContainText(number),
      expect(frame.locator('body')).not.toContainText(sibling.row.invoiceNo),
      expect(frame.locator('body')).not.toContainText(file.name),
    ])
    await snap(page, '08-owner-record')
    expect(new URL(page.url()).pathname).toBe('/campus')
    expect(pages).toBe(0)
    expect(attempts).toEqual([frameURL])
    expect(posts).toEqual([200])
    const [finalProofs, finalAudit, finalLedger, revenueShares] = await Promise.all([
      proofs(), audit(), ledger(), db.revenueShareTransaction.count(),
    ])
    expect(finalProofs).toEqual(saved)
    expect(finalAudit).toEqual([{ actorId: first.user.id, entity: 'Payment', entityId: target.row.id }])
    expect(finalLedger).toEqual(before)
    expect(revenueShares).toBe(0)
    console.log('inside-proof', JSON.stringify({
      project: info.project.name, mode, number, selected: target.program.titleAr,
      before: initialTotals, proof: proof.id, checksum: proof.checksum, status: proof.status, bytes: bytes.length,
      unchangedInvoices: before.length, invoiceId: target.row.id, otherSessionInvoices: second.payments.length, posts, pages, trace
    }))
  })
}
