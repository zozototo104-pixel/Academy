import {defineConfig, webkit} from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'campus-isolation.spec.ts',
  workers: 1,
  timeout: 360000,
  expect: {timeout: 60000},
  use: { serviceWorkers:'block', actionTimeout:90000 },
  projects: [
    { name:'chromium', use:{browserName:'chromium',
      launchOptions:{executablePath:process.env.CAMPUS_CHROMIUM_PATH,args:['--disable-webgl']}}},
    { name:'webkit', use:{browserName:'webkit',launchOptions:{executablePath:webkit.executablePath()}} },
  ],
})
