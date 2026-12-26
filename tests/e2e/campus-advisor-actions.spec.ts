import { expect, test } from '@playwright/test'

test('advisor options distinguish the meeting request from general supervision', async ({ page, baseURL }) => {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Advisor action fixtures require a loopback-only preview')
  }
  const path = '/dashboard/program/qa?tab=supervision'
  await page.route('**/api/auth/me', route => route.fulfill({ json: { user: { id: 'qa-student', role: 'STUDENT' } } }))
  await page.route('**/api/campus/context', route => route.fulfill({ headers: { 'X-Campus-Viewer': JSON.stringify(['qa-student', 'STUDENT']) }, json: {
    role: 'STUDENT', name: 'طالب تجريبي',
    programs: [{
      id: 'qa', title: 'برنامج تجريبي', state: 'active', study: true,
      humanSupervisor: true, supervisor: 'مشرف تجريبي',
    }],
    cards: [{ desk: 'advisor', programId: 'qa', title: 'برنامج تجريبي',
      detail: 'مشرف تجريبي', label: 'فتح الإشراف', href: path }],
  } }))
  await page.goto('/campus#desk=advisor', { waitUntil: 'domcontentloaded' })
  const office = page.getByRole('region', { name: /^حوار / })
  await office.getByRole('tab', { name: 'خيارات الموظف' }).click()
  await office.getByText('طلب لقاء مع المشرف', { exact: true }).click()
  await expect(office.getByRole('link', { name: 'متابعة طلب اللقاء في الإشراف', exact: true }))
    .toHaveAttribute('href', path + '&campusMeeting=1')
  await expect(office.getByRole('link', { name: 'فتح الإشراف', exact: true }))
    .toHaveAttribute('href', path)
})
