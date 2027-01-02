import { defineConfig } from '@playwright/test'

// Dedicated local-only suite. Never inherit the default remote Playwright URL.
export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'supervisor-office-boundaries.spec.ts',
  use: { baseURL: 'http://127.0.0.1:3479' },
  projects: ['chromium', 'webkit'].map(name => ({name, use: {browserName: name as 'chromium'|'webkit'}})),
  workers: 1, retries: 0, forbidOnly: true, timeout: 120000, expect: {timeout: 15000},
})
