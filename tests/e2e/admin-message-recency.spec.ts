import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

test('admin conversation list refreshes after an outgoing message and a later student reply', async ({ page }) => {
  const origin = 'http://admin-message-recency.test'
  const dir = mkdtempSync(join(process.cwd(), '.admin-message-recency-browser-'))
  const entry = join(dir, 'fixture.tsx'), output = join(dir, 'fixture.js')
  const a = { admission: { id: 'a', fullName: 'طالب أول', program: 'برنامج' }, lastMessage: null, unread: 0 }
  const b = { admission: { id: 'b', fullName: 'طالب ثان', program: 'برنامج' }, lastMessage: null, unread: 0 }
  let sent = false
  const makeMessage = (senderRole: string, content: string) => ({ id: senderRole, senderRole, content, createdAt: new Date().toISOString() })
  let order: Array<{ admission: typeof a.admission; lastMessage: ReturnType<typeof makeMessage> | null; unread: number }> = [a, b]
  try {
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {AdminDirectMessagesTab} from '@/components/aact/AdminDirectMessagesTab'
createRoot(document.getElementById('root')!).render(<AdminDirectMessagesTab />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    await page.clock.install({ time: new Date('2026-12-12T12:00:00Z') })
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><main id="root"></main><script type="module" src="/fixture.js"></script></html>' })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: readFileSync(output, 'utf8') })
      if (url.pathname === '/api/admin/messages') return route.fulfill({ json: { conversations: order, total: order.length } })
      if (url.pathname === '/api/supervisor/messages' && req.method() === 'POST') {
        const payload = req.postDataJSON()
        if (payload.admissionId !== 'b' || payload.scope !== 'ADMIN') return route.fulfill({ status: 400, json: {} })
        sent = true
        const message = makeMessage('ADMIN', payload.content)
        order = [{ ...b, lastMessage: message }, a]
        return route.fulfill({ json: { ok: true, message } })
      }
      if (url.pathname === '/api/supervisor/messages') return route.fulfill({ json: { messages: [] } })
      return route.fulfill({ json: {} })
    })
    await page.goto(origin)
    const rows = page.getByRole('button', { name: /طالب (أول|ثان)/ })
    await expect(rows.first()).toContainText('طالب أول')
    await page.getByRole('button', { name: /طالب ثان/ }).click()
    await page.getByPlaceholder('اكتب رسالة للطالب…').fill('رسالة الإدارة')
    await page.getByRole('button', { name: 'إرسال', exact: true }).click()
    await expect.poll(() => sent).toBe(true)
    await page.getByRole('button', { name: 'العودة للطلاب' }).click()
    await expect(rows.first()).toContainText('أنت: رسالة الإدارة')
    order = [{ ...a, lastMessage: makeMessage('STUDENT', 'رد الطالب') }, b]
    await page.clock.fastForward(25_000)
    await expect(rows.first()).toContainText('الطالب: رد الطالب')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
