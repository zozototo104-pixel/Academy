import {defineConfig} from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser',
  testMatch: 'staff-official-browser.spec.ts',
  use: {baseURL: 'http://127.0.0.1:3483', serviceWorkers: 'block'},
  projects: ['chromium', 'webkit'].map(name=>({name,use:{browserName:name as 'chromium'|'webkit',...(name==='chromium'&&process.env.STAFF_BROWSER_CHROMIUM?{launchOptions:{executablePath:process.env.STAFF_BROWSER_CHROMIUM}}:{})}})),
  workers: 1, retries: 0, forbidOnly: true, timeout: 300000, expect: {timeout: 45000},
})
