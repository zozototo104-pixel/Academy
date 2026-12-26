import { defineConfig, devices } from '@playwright/test'

if (process.env.CAMPUS_FINANCE_E2E_REQUIRED !== '1') throw new Error('Finance browser acceptance requires its dedicated CI flag')
const baseURL = process.env.E2E_BASE_URL
if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(baseURL)) throw new Error('Disposable loopback finance server required')

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'campus-finance-journey.spec.ts',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  retries: 0,
  workers: 1,
  reporter: 'list',
  forbidOnly: true,
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], baseURL } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], baseURL } },
  ],
})
