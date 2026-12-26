import { defineConfig, devices } from '@playwright/test'

if (process.env.CAMPUS_RESEARCH_E2E_REQUIRED !== '1' || process.env.E2E_BASE_URL !== 'http://127.0.0.1:3481') {
  throw new Error('Dedicated disposable campus research acceptance required')
}
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'campus-research-journey.spec.ts',
  timeout: 120000,
  expect: { timeout: 30000 },
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], baseURL: process.env.E2E_BASE_URL } }],
})
