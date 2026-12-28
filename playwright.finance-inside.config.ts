import { defineConfig, webkit } from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser', testMatch: 'finance-inside.spec.ts',
  reporter: 'list', workers: 1, retries: 0, outputDir: 'test-results/finance-inside',
  use: { baseURL: 'http://127.0.0.1:3247', serviceWorkers: 'block', actionTimeout: 5000, screenshot: 'only-on-failure' },
  projects: (['chromium', 'webkit'] as const).flatMap(browserName => [false, true].map(mobile => ({
    name: browserName + (mobile ? '-phone' : '-laptop'),
    timeout: browserName === 'chromium' ? 45_000 : 30_000,
    use: {
      browserName, viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
      hasTouch: mobile, isMobile: mobile,
      launchOptions: { executablePath: browserName === 'webkit' ? webkit.executablePath() : process.env.CAMPUS_CHROMIUM_PATH || undefined },
    },
  }))),
})
