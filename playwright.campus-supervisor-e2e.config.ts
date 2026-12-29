import { defineConfig, webkit } from '@playwright/test'

const origin = process.env.CAMPUS_SUPERVISOR_E2E_ORIGIN || 'http://127.0.0.1:3258'

export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'campus-supervisor-dialogue-e2e.spec.ts',
  reporter: 'list',
  workers: 1,
  retries: 0,
  outputDir: 'test-results/campus-supervisor-dialogue-e2e',
  use: {
    baseURL: origin,
    serviceWorkers: 'block',
    actionTimeout: 10_000,
    screenshot: 'only-on-failure',
    timezoneId: 'UTC',
  },
  projects: (['chromium', 'webkit'] as const).flatMap(browserName =>
    ([true, false] as const).map(mobile => ({
      name: `${browserName}-${mobile ? 'mobile' : 'desktop'}`,
      timeout: 90_000,
      use: {
        browserName,
        viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
        hasTouch: mobile,
        isMobile: mobile,
        launchOptions: {
          executablePath:
            browserName === 'webkit'
              ? process.env.CAMPUS_WEBKIT_PATH || webkit.executablePath()
              : process.env.CAMPUS_CHROMIUM_PATH || undefined,
          ...(browserName === 'chromium' ? { args: ['--disable-webgl'] } : {}),
        },
      },
    })),
  ),
})
