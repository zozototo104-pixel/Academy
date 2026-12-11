import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const origin = 'http://localhost:8138'
const program = { id: 'fixture-program', titleAr: 'برنامج الاختبار', semestersCount: 1 }
const editionId = '5eb930cc-832a-49c5-b506-62cc6bff65e5'
let dir: string, bundle: string

test.beforeAll(() => {
  dir = mkdtempSync(join(process.cwd(), '.curriculum-publication-browser-'))
  const entry = join(dir, 'entry.tsx'), output = join(dir, 'fixture.js')
  writeFileSync(entry, `import {createRoot} from 'react-dom/client'
import {ManualUnitWorkspace} from '@/components/aact/ManualUnitWorkspace'
import {LearningCohortsWorkspace} from '@/components/aact/LearningCohortsWorkspace'
createRoot(document.getElementById('root')!).render(location.pathname==='/cohorts'
  ? <LearningCohortsWorkspace programId="fixture-program" planApproved admin/>
  : <ManualUnitWorkspace cohortOnly/>)`)
  execFileSync('bun', ['build', entry, '--target=browser', '--format=esm', '--define', 'process.env.NODE_ENV="production"', '--outfile=' + output])
  bundle = readFileSync(output, 'utf8')
})
test.afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

for (const width of [390, 1366]) {
  test('authorized preview confirms the reviewed edition and pins only the selected edition: ' + width, async ({ page }) => {
    const edition = { id: editionId, revision: 2, planRevision: 7, createdAt: '2026-12-09T20:00:00.000Z', activatedAt: null as string | null }
    const cohort = { id: 'fixture-cohort', title: 'دفعة الاختبار', program, programId: program.id,
      planRevision: 7, revision: 3, status: 'SCHEDULE_APPROVED', startPolicy: 'MINIMUM',
      minimumStudents: 1, maximumStudents: 2, eligibleCount: 0, members: [],
      waiting: [{ admissionId: 'fixture-admission', name: 'طالب الاختبار', eligible: true }],
      scheduledStartAt: '2020-01-01T12:00:00.000Z', stalePlan: false, activatedAt: null as string | null }
    const writes: Array<{ path: string; body: unknown }> = []
    let optedIn = false
    let capabilityReads = 0
    await page.route('**/*', async route => {
      const request = route.request(), u = new URL(request.url())
      if (u.origin !== origin) return route.abort()
      if (['/workspace', '/cohorts'].includes(u.pathname)) return route.fulfill({
        contentType: 'text/html', body: '<!doctype html><html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width, initial-scale=1"><main id="root"></main><script type="module" src="/fixture.js"></script></html>',
      })
      if (u.pathname === '/fixture.js') return route.fulfill({ contentType: 'application/javascript', body: bundle })
      if (u.pathname === '/api/supervisor/cohort-unit-drafts') return route.fulfill({ json: u.search
        ? { program, cohortId: cohort.id, planRevision: 7, canReview: true, units: [], books: [], curriculumVersions: [edition] }
        : { cohorts: [cohort] } })
      if (u.pathname === '/api/admin/cohort-curriculum') return route.fulfill({
        json: { version: edition, units: [{ id: 'fixture-unit', title: 'وحدة معتمدة', semester: 1, revision: 1 }] },
      })
      if (u.pathname === '/api/admin/cohort-curriculum/publish') {
        if (request.method() === 'POST') {
          writes.push({ path: u.pathname, body: request.postDataJSON() })
          edition.activatedAt = '2026-12-10T09:00:00.000Z'
          return route.fulfill({ status: 201, json: { ok: true, version: edition } })
        }
        capabilityReads++
        return route.fulfill({ json: { enabled: optedIn, canPublish: optedIn && !edition.activatedAt,
          requiresEdition: !!edition.activatedAt, versions: edition.activatedAt ? [edition] : [] } })
      }
      if (u.pathname === '/api/learning-cohorts') return route.fulfill({ json: { cohorts: [cohort], deferredEnrollmentEnabled: true } })
      if (u.pathname === '/api/learning-cohorts/launch') {
        writes.push({ path: u.pathname, body: request.postDataJSON() })
        cohort.activatedAt = '2026-12-10T10:00:00.000Z'
        return route.fulfill({ json: { count: 1 } })
      }
      return route.fulfill({ status: 404, json: { error: 'Not part of this isolated fixture' } })
    })
    await page.setViewportSize({ width, height: 840 })
    const openReview = () => page.getByRole('button', { name: 'عرض محتوى الإصدار 2' }).click()
    const publish = page.getByRole('button', { name: 'اعتماد نشر الإصدار 2 على المعاينة' })
    await page.goto(origin + '/workspace')
    await openReview()
    await expect.poll(() => capabilityReads).toBe(1)
    await expect(publish).toHaveCount(0)
    expect(writes).toEqual([])

    optedIn = true
    await page.reload()
    await openReview()
    await expect(publish).toBeDisabled()
    await page.getByRole('checkbox', { name: 'أؤكد النشر لهذه الدفعة التجريبية فقط' }).check()
    await publish.click()
    await expect(page.getByText('سبق تفعيله', { exact: true })).toBeVisible()
    expect(writes).toEqual([{ path: '/api/admin/cohort-curriculum/publish',
      body: { cohortId: cohort.id, versionId: editionId, planRevision: 7, versionRevision: 2 } }])

    await page.goto(origin + '/cohorts')
    await page.getByRole('button', { name: 'إطلاق الدراسة', exact: true }).click()
    const editions = page.getByRole('combobox', { name: 'إصدار المنهج المنشور للدفعة' })
    const activate = page.getByRole('button', { name: 'تأكيد بدء الدراسة وإنشاء التسجيلات' })
    await expect(editions).toBeVisible()
    await expect(activate).toBeDisabled()
    expect(writes).toHaveLength(1)
    await editions.selectOption(editionId)
    await activate.click()
    await expect(page.getByRole('status').filter({ hasText: 'تم بدء الدراسة في الدفعة' })).toBeVisible()
    expect(writes[1]).toEqual({ path: '/api/learning-cohorts/launch',
      body: { cohortId: cohort.id, revision: 3, curriculumVersionId: editionId } })
    expect(writes).toHaveLength(2)
  })
}
