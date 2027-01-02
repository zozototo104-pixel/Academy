import {defineConfig, webkit} from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser', testMatch: 'campus-windows.spec.ts', workers: 1, retries: 0,
  use: {baseURL: 'http://127.0.0.1:3213', serviceWorkers: 'block', trace: 'on', actionTimeout: 5000},
  reporter: 'list', outputDir: 'test-results/campus-windows',
  projects: (['chromium','webkit'] as const).flatMap(browserName => [false,true].map(phone => ({
    name: browserName + (phone ? '-phone' : '-laptop'),
    use: {
      browserName, hasTouch: phone, isMobile: phone,
      viewport: phone ? {width:390,height:844} : {width:1366,height:900},
      launchOptions: {executablePath: browserName === 'webkit' ? webkit.executablePath() : process.env.CAMPUS_CHROMIUM_PATH || undefined},
    },
  }))),
})
