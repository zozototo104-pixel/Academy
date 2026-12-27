import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const origin = 'http://thesis-renderer.fixture.test'
function fixture(account: 'a' | 'b' = 'a', mode = 'ACADEMY') {
  const a = account === 'a'
  const title = a ? 'بحث الطالب الاصطناعي الأول' : 'بحث الطالب الاصطناعي الآخر'
  const admission = { id: account, programId: 'program-' + account, status: 'THESIS', supervisorName: 'مشرف اختبار', program: { titleAr: 'برنامج ' + account } }
  return {
    topics: [], titleRequests: [], titleScopeClear: true, thesisPlan: null,
    thesisGate: { required: true, open: true, reasons: [], cumulative: 100 },
    admissions: [{ id: admission.id, programTitle: admission.program.titleAr, enrollmentStatus: 'ACTIVE' }],
    admission,
    thesis: { id: 'thesis-' + account, title, abstract: '', status: 'SCHEDULED', defenseDate: '2027-01-10T10:00:00Z',
      defenseMode: mode, recordingUrl: '/recording-fixture', defenseSessions: [{ id: 'session-' + account, state: 'SCHEDULED', outcomeDecisions: [] }],
      createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
  }
}

test('research renderer: stale is read-only and closes portals; revocation is sticky and ignores older reads', async ({ page }) => {
  test.setTimeout(90_000)
  const dir = mkdtempSync(join(process.cwd(), '.thesis-renderer-'))
  let response: { status: number; body: unknown } = { status: 200, body: fixture() }
  let defer = false
  const pending: import('@playwright/test').Route[] = []
  const external: string[] = []
  let recordingOpened = 0
  try {
    const entry = join(dir, 'entry.tsx'), out = join(dir, 'entry.js')
    writeFileSync(entry, "import {createRoot} from 'react-dom/client'\nimport {StudentThesisTab} from '@/components/aact/StudentThesisTab'\ncreateRoot(document.getElementById('root')!).render(<StudentThesisTab fixedAdmissionId='a'/>)")
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + out])
    await page.clock.install()
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) { external.push(url.origin); return route.abort() }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="ar" dir="rtl"><div id="root"></div><script type="module" src="/entry.js"></script></html>' })
      if (url.pathname === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: readFileSync(out, 'utf8') })
      if (url.pathname === '/recording-fixture') { recordingOpened++; return route.fulfill({ status: 200, body: 'synthetic only' }) }
      if (url.pathname === '/api/thesis' && route.request().method() === 'GET') {
        if (defer) { pending.push(route); return }
        return route.fulfill({ status: response.status, json: response.body })
      }
      // No media or other service is contacted; child requests receive an isolated failure.
      return route.fulfill({ status: 500, json: { error: 'fixture only' } })
    })
    const original = page.getByText('بحث الطالب الاصطناعي الأول', { exact: true }).first()
    const other = page.getByText('بحث الطالب الاصطناعي الآخر', { exact: true })
    const room = page.getByRole('button', { name: /دخول قاعة المناقشة/ })
    const stale = page.getByText(/آخر قراءة رسمية/)
    const retry = page.getByRole('button', { name: /إعادة المحاولة/ }).first()
    const reset = async (mode = 'ACADEMY') => {
      response = { status: 200, body: fixture('a', mode) }; defer = false
      await page.goto(origin)
      await expect(original).toBeVisible()
    }
    const poll = async (status: number, body: unknown = { error: 'fixture failure' }) => {
      response = { status, body }
      await page.clock.runFor(16_000)
    }
    const expectRevoked = async () => {
      await expect(original).toHaveCount(0)
      await expect(other).toHaveCount(0)
      await expect(room).toHaveCount(0)
      await expect(page.getByRole('button', { name: /إعادة تحميل الصفحة/ })).toBeVisible()
      await expect(retry).toHaveCount(0)
    }
    await reset()
    await expect(room).toBeEnabled()
    await room.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await poll(503)
    await expect(stale).toBeVisible()
    await expect(original).toBeVisible()
    await expect(room).toBeDisabled()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const recording = page.locator('a[href="/recording-fixture"]')
    await expect(recording).toHaveCount(1)
    expect(await recording.evaluate(el => {
      const fieldset = el.closest('fieldset')
      ;(el as HTMLElement).focus()
      return Boolean(fieldset?.disabled && fieldset.inert && document.activeElement !== el)
    })).toBe(true)
    await page.keyboard.press('Enter')
    expect(recordingOpened).toBe(0)
    expect(new URL(page.url()).pathname).toBe('/')
    response = { status: 200, body: fixture() }
    await retry.click()
    await expect(stale).toHaveCount(0)
    await expect(room).toBeEnabled()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await reset('ZOOM')
    const zoom = page.getByRole('button', { name: /دخول مناقشة Zoom/ })
    await expect(zoom).toBeVisible()
    await poll(503)
    await expect(stale).toBeVisible()
    await expect(zoom).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    response = { status: 200, body: fixture('a', 'ZOOM') }
    await retry.click()
    await expect(zoom).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    for (const status of [401, 403, 404]) {
      await reset(); await poll(status); await expectRevoked()
      await poll(200, fixture())
      await expect(original).toHaveCount(0)
    }
    for (const body of [fixture('b'), { topics: [], admissions: [], admission: null, thesis: null }]) {
      await reset(); await poll(200, body); await expectRevoked()
      await poll(200, fixture()); await expect(original).toHaveCount(0)
    }
    await reset()
    defer = true; pending.length = 0
    await page.clock.runFor(32_000)
    await expect.poll(() => pending.length).toBe(2)
    await pending[1].fulfill({ status: 401, json: { error: 'fixture unauthorized' } })
    await expectRevoked()
    await pending[0].fulfill({ status: 200, json: fixture() })
    await expectRevoked()
    // The browser never accessed a non-fixture address.
    expect(external).toEqual([])
    expect(recordingOpened).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
