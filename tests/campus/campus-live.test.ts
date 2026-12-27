import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
function run(code: string) {
  const result = Bun.spawnSync([process.execPath, '-e', "import assert from 'node:assert/strict'\n" + code])
  if (result.exitCode) throw new Error(result.stderr.toString())
}
test('hall presence and review retain distinct identities on refresh', () => {
  const source = readFileSync('src/components/campus/CampusHall.tsx', 'utf8')
  const keys = ['SharedSpace', 'Review'].map((name) => source.split('<' + name + ' key={')[1]?.split('}')[0])
  expect(keys.every(Boolean)).toBe(true)
  expect(keys[0]).not.toBe(keys[1])
})
test('campus live requires permission and uses the office voice and role', () =>
  run(`
 import {mock} from 'bun:test'
 let permission=null,profile={}
 mock.module('@/lib/campus-access',()=>({voicePermission:async()=>permission}))
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>profile}))
 const {campusLiveDesk:desk}=await import('./src/lib/campus-live')
 const {directory}=await import('./src/components/campus/campus-data')
 assert.equal(await desk('advisor'),null)
 permission='member'
 assert.equal(await desk('unknown'),null)
 for(const d of directory){
   const live=await desk(d.id)
   assert.equal(live.voice,d.female?'Kore':'Charon')
   assert.ok(live.instruction.includes(d.role))
 }
 profile={voiceGender:'male',instructions:'PRIVATE-DESK-INSTRUCTION'}
 assert.equal((await desk('advisor')).voice,'Charon')
 assert.ok(!(await desk('advisor')).instruction.includes('PRIVATE-DESK-INSTRUCTION'))
 profile={voiceGender:'female'}
 assert.equal((await desk('advisor')).voice,'Kore')
 profile={voice:false}
 assert.equal(await desk('advisor'),null)
 permission='admin'
 assert.ok(await desk('advisor'))
 profile={ai:false}
 assert.equal(await desk('advisor'),null)
`))
test('missing and late speech events resume only once and hangup cancels playback', () =>
  run(`
 const {speakCampusReply}=await import('./src/components/campus/campus-tts')
 let tick,now=0,done=0,lines=[]
 globalThis.window={setTimeout(fn){tick=fn},clearTimeout(){tick=null}}
 Date.now=()=>now
 globalThis.SpeechSynthesisUtterance=class{}
 const voice={lang:'ar-SA',localService:true}
 const synth={getVoices:()=>[voice],speak:l=>lines.push(l),cancel(){}}
 const start=()=>speakCampusReply(synth,'سؤال '.repeat(38),1,()=>done++)
 start()
 lines[0].onstart()
 const late=lines[0].onend
 now=2000
 tick();tick();late()
 assert.equal(lines.length,2)
 assert.ok(lines.every(line=>line.voice===voice&&line.lang===voice.lang))
 lines[1].onend();tick()
 assert.equal(done,1)
 const stop=start()
 const after=lines[2].onend
 stop();after()
 assert.equal(done,1)
 assert.equal(tick,null)
`))

test('Campus holds unverified external voice without disabling browser speech', async () => {
  const { campusGeminiLiveEnabled } = await import('../../src/lib/campus-gemini-live-policy')
  expect(campusGeminiLiveEnabled()).toBe(false)
  const call = readFileSync('src/components/campus/CampusCall.tsx', 'utf8')
  expect(call).toContain('campusGeminiLiveEnabled(deskLiveEnabled)')
  expect(call).toContain('void begin()')
  const route = readFileSync('src/app/api/ai/gemini-live/session/route.ts', 'utf8')
  expect(route.indexOf('body.campusDesk !== undefined) return openCampusLive')).toBeGreaterThan(0)
  expect(route.indexOf('return openCampusLive')).toBeLessThan(route.indexOf('await getGeminiLiveAllowance'))
})
