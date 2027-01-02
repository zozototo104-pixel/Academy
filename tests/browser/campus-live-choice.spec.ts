import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const origin='http://campus-live-choice.test'
// Real browser controls/components, synthetic server entitlement only. No
// provider token, live microphone, academic data, payment or external network.
test('server verified Live option, consent and revocation preserve local voice', async ({page}) => {
  const dir=mkdtempSync(join(process.cwd(),'.campus-live-choice-'))
  let enabled=false,active=true
  let sessionRequests=0
  try {
    const entry=join(dir,'fixture.tsx'),output=join(dir,'fixture.js')
    writeFileSync(entry,`import {createRoot} from 'react-dom/client'
import {CampusPass} from '@/components/campus/CampusPass'
import CampusCall from '@/components/campus/CampusCall'
createRoot(document.getElementById('root')!).render(<CampusPass plan="voice">{allowLive=><CampusCall allowLive={allowLive} desk="advisor" ask={async()=>"synthetic"} disabled={false}/>}</CampusPass>)`)
    execFileSync('bun',['build',entry,'--target=browser','--format=esm','--define','process.env.NODE_ENV="production"','--outfile='+output])
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:()=>{throw Error('Microphone must not start automatically')}}})
    })
    await page.route('**/*',async route=>{
      const u=new URL(route.request().url())
      if(u.origin!==origin)return route.abort()
      if(u.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html lang="ar" dir="rtl"><main id="root"></main><script type="module" src="/fixture.js"></script></html>'})
      if(u.pathname==='/fixture.js')return route.fulfill({contentType:'application/javascript',body:readFileSync(output,'utf8')})
      if(u.pathname==='/api/campus/access')return route.fulfill({json:{signedIn:true,active,automatic:true,canBuy:false,price:null,waiting:false,until:null,geminiLive:enabled,geminiLiveConfigured:enabled}})
      if(u.pathname==='/api/ai/gemini-live/session')sessionRequests++
      return route.abort()
    })
    await page.goto(origin)
    const external=page.getByRole('button',{name:'محادثة حيّة · Gemini Live'})
    const local=page.getByRole('button',{name:'صوت المتصفّح · TTS'})
    const consent=page.getByRole('checkbox')
    await expect(external).toBeDisabled()
    await expect(local).toBeEnabled()
    await expect(page.getByRole('button',{name:'بدء المحادثة الصوتية'})).toBeDisabled()
    const refreshed=async()=>{
      const read=page.waitForResponse(r=>r.url().includes('/api/campus/access?plan=voice'))
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await read
    }
    enabled=true;await refreshed()
    await expect(external).toBeEnabled()
    await external.click()
    const start=page.getByRole('button',{name:'بدء Gemini Live'})
    await expect(start).toBeDisabled()
    await expect(page.getByText(/عمري 18 سنة أو أكثر/)).toBeVisible()
    await consent.check();await expect(start).toBeEnabled()
    enabled=false;await refreshed()
    await expect(start).toBeDisabled();await expect(external).toBeDisabled()
    await local.click();await expect(consent).not.toBeChecked()
    await expect(page.getByRole('button',{name:'بدء المحادثة الصوتية'})).toBeDisabled()
    active=false;await refreshed()
    await expect(local).toHaveCount(0)
    expect(sessionRequests).toBe(0)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
