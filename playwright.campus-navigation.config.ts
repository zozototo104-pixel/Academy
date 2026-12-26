import {defineConfig,webkit} from '@playwright/test'

const chromium = {executablePath:process.env.CAMPUS_CHROMIUM_PATH}
export default defineConfig({
  testDir:'./tests/browser', testMatch:'campus-navigation.spec.ts', workers:1, retries:0,
  timeout:420000, expect:{timeout:25000}, reporter:'list',
  use:{baseURL:'http://127.0.0.1:3195',serviceWorkers:'block', actionTimeout:100000},
  projects:[
    {name:'phone',grep:/directory/,use:{browserName:'chromium',viewport:{width:320,height:600},
      isMobile:true,hasTouch:true,launchOptions:{...chromium,args:['--disable-webgl']}}},
    {name:'webkit',grep:/directory/,use:{browserName:'webkit',launchOptions:{executablePath:webkit.executablePath()},viewport:{width:390,height:844},isMobile:true,hasTouch:true}},
    {name:'laptop',grep:/directory/,use:{browserName:'chromium',viewport:{width:1280,height:800},launchOptions:chromium}},
    ...[false,true].map(phone=>({
      name:phone?'scene-phone':'scene-laptop',grep:/WebGL/,
      use:{browserName:'chromium' as const,viewport:phone?{width:375,height:812}:{width:1280,height:800},
        hasTouch:phone,isMobile:phone,launchOptions:{...chromium,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}},
    })),
  ],
})
