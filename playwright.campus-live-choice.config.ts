import {defineConfig,webkit} from '@playwright/test'
export default defineConfig({
 testDir:'./tests/browser',testMatch:'campus-live-choice.spec.ts',workers:1,retries:0,reporter:'list',
 use:{serviceWorkers:'block',screenshot:'only-on-failure'},
 projects:['chromium','webkit'].map(browserName=>({name:browserName,use:{browserName:browserName as 'chromium'|'webkit',viewport:{width:390,height:844},launchOptions:{executablePath:browserName==='webkit'?webkit.executablePath():process.env.CAMPUS_CHROMIUM_PATH||undefined}}})),
})
