import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

test('student sees a postponed lecture without a next card, join, or calendar export', async ({ page }) => {
  const origin = 'http://student-postponed-lecture.test'
  const dir = mkdtempSync(join(process.cwd(), '.student-postponed-browser-'))
  const errors: string[] = []
  const now = new Date('2030-04-02T11:00:00.000Z')
  const session = {
    description: null, programTitle: 'برنامج تجريبي', supervisorName: null,
    startsAt: '2030-04-02T11:08:00.000Z', endsAt: '2030-04-02T12:08:00.000Z',
    joinOpensAt: '2030-04-02T10:53:00.000Z', deliveryMode: 'EXTERNAL_LINK',
    provider: 'ZOOM', zoomInAcademy: true,
  }
  const postponed = { ...session, id: 'postponed', title: 'محاضرة أُجّلت', status: 'RESCHEDULED', canJoin: false }
  const replacement = { ...session, id: 'replacement', title: 'محاضرة بالموعد الجديد', status: 'SCHEDULED', canJoin: true }
  let showReplacement = false
  try {
    const entry = join(dir, 'fixture.tsx'), output = join(dir, 'fixture.js')
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {StudentLectures} from '@/components/aact/StudentLectures'
createRoot(document.getElementById('root')!).render(<StudentLectures programId="qa-program"/>)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    const requireModule = createRequire(join(process.cwd(), 'package.json'))
    const tailwind = requireModule('@tailwindcss/postcss')
    const cssPath = join(process.cwd(), 'src/app/globals.css')
    const { css } = await requireModule('postcss')([(tailwind.default ?? tailwind)({ base: process.cwd() })])
      .process(readFileSync(cssPath, 'utf8'), { from: cssPath })
    page.on('pageerror', error => errors.push(error.message))
    await page.clock.setFixedTime(now)
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url())
      if (url.origin === origin && req.method() === 'GET') {
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
          '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><main id="root" class="p-3"></main><script type="module" src="/fixture.js"></script></html>' })
        if (url.pathname === '/fixture.css') return route.fulfill({ contentType: 'text/css', body: css })
        if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: readFileSync(output, 'utf8') })
        if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
        if (url.pathname === '/api/my/lectures' && url.searchParams.get('programId') === 'qa-program')
          return route.fulfill({ json: { sessions: showReplacement ? [postponed, replacement] : [postponed] } })
        if (url.pathname === '/api/my/lecture-videos' && url.searchParams.get('programId') === 'qa-program')
          return route.fulfill({ json: { videos: [] } })
      }
      errors.push(req.method() + ' ' + url.pathname)
      return route.abort()
    })

    for (const width of [320, 390, 1348]) {
      await page.setViewportSize({ width, height: 850 })
      showReplacement = false
      await page.goto(origin)
      await expect(page.locator('span').filter({ hasText: /^محاضرة أُجّلت$/ })).toBeVisible()
      await expect(page.getByRole('heading', { name: postponed.title })).toHaveCount(0)
      await expect(page.getByText('المحاضرة القادمة', { exact: true })).toHaveCount(0)
      await expect(page.getByText('مؤجلة', { exact: true })).toBeVisible()
      await expect(page.getByText('لا توجد محاضرات قادمة في برامجك حاليًا.', { exact: true })).toBeVisible()
      await expect(page.getByText('انضم إلى المحاضرة', { exact: true })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'أضف إلى تقويمك' })).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

      showReplacement = true
      await page.reload()
      await expect(page.getByRole('heading', { name: replacement.title })).toBeVisible()
      await expect(page.getByText(postponed.title, { exact: true })).toBeVisible()
      const calendar = page.getByRole('link', { name: 'أضف إلى تقويمك' })
      await expect(calendar).toHaveCount(2)
      for (const i of [0, 1]) await expect(calendar.nth(i)).toHaveAttribute('href', '/api/my/lectures/replacement/ics')
      await expect(page.locator('a[href="/lecture-room/replacement"]')).toHaveCount(2)
      await expect(page.locator('a[href="/lecture-room/postponed"]')).toHaveCount(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
    expect(errors).toEqual([])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
