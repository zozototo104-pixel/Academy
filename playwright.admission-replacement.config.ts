import { defineConfig } from '@playwright/test'

// Dedicated local-only suite. Never inherit the default remote Playwright URL.
export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'admission-replacement.spec.ts',
  use: { serviceWorkers: 'block', viewport: { width: 1800, height: 1050 }, baseURL: 'http://127.0.0.1:3486' },
  projects: ['chromium', 'webkit'].map(name => ({ name, use: { browserName: name as 'chromium' | 'webkit' } })),
  workers: 1, retries: 0, forbidOnly: true, timeout: 180000, expect: { timeout: 25000 },
})
