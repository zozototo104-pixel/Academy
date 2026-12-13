import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

test('semester review advances through an empty page and opens an old notification target directly', async ({ page }) => {
  const origin = 'http://admin-semester-review.test'
  const dir = mkdtempSync(join(process.cwd(), '.admin-semester-review-browser-'))
  const old = {
    enrollmentId: 'old', semester: 2, userId: 'student', programId: 'program',
    studentName: 'طالب الفصل الأقدم', studentEmail: null, programTitle: 'برنامج تجريبي',
    raiseSource: 'DEADLINE', raisedAt: '2026-02-01T00:00:00Z', scoreAtRaise: null,
  }
  const entry = join(dir, 'fixture.tsx'), output = join(dir, 'fixture.js')
  let cursorCalls = 0
  let targetCalls = 0
  try {
    writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {AdminCertificatesTab} from '@/components/aact/AdminExtras'
createRoot(document.getElementById('root')!).render(<AdminCertificatesTab />)`)
    execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ar" dir="rtl"><main id="root"></main><script type="module" src="/fixture.js"></script></html>' })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: readFileSync(output, 'utf8') })
      if (url.pathname === '/api/admin/graduation-requests') {
        if (url.searchParams.get('semesterReviewCursor') === 'page2') {
          cursorCalls += 1
          return route.fulfill({ json: { semesterReviews: [old], semesterReviewNextCursor: null } })
        }
        if (url.searchParams.get('semesterReviewTarget') === 'old:2') {
          targetCalls += 1
          return route.fulfill({ json: { semesterReview: old } })
        }
        return route.fulfill({ json: { requests: [], semesterReviews: [], semesterReviewNextCursor: 'page2' } })
      }
      if (url.pathname === '/api/admin/semester-approvals' && url.searchParams.get('enrollmentId') === 'old' && url.searchParams.get('semester') === '2')
        return route.fulfill({ json: { blockers: [], canApprove: false } })
      return route.fulfill({ json: {} })
    })

    await page.goto(origin)
    const oldCard = page.getByRole('heading', { name: old.studentName })
    const more = page.getByRole('button', { name: 'عرض المزيد من نتائج الفصول' })
    await expect(more).toBeEnabled()
    await expect(oldCard).toHaveCount(0)
    await more.click()
    await expect(oldCard).toBeVisible()
    await expect(more).toHaveCount(0)
    expect(cursorCalls).toBe(1)

    await page.goto(origin + '/?view=admin&tab=certs&semesterReview=old%3A2')
    await expect(oldCard).toBeVisible()
    await expect(page.getByRole('button', { name: 'اعتماد نتيجة الفصل', exact: true })).toBeDisabled()
    expect(targetCalls).toBe(1)
    expect(cursorCalls).toBe(1)
    await more.click()
    await expect(more).toHaveCount(0)
    await expect(oldCard).toHaveCount(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
