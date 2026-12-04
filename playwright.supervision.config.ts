import { defineConfig } from '@playwright/test'

// This suite has no live server, credentials or production base URL.
export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'thesis-supervision-privacy.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 30000,
  use: { browserName: 'chromium' },
  reporter: 'list',
})
