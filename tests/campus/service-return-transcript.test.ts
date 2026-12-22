import { test } from 'bun:test'
import assert from 'node:assert/strict'

const desk = await Bun.file('src/components/campus/CampusDesk.tsx').text()
const preview = await Bun.file('src/components/campus/CampusPreview.tsx').text()
const start = desk.indexOf('async function campusViewer(')
const end = desk.indexOf('export function lectureTiming(', start)
assert.ok(start >= 0 && end > start)
const hookSource = new Bun.Transpiler({ loader: 'ts' }).transformSync(
  desk.slice(start, end).replace('export function useVisitData', 'function useVisitData'),
)
const sampleContext = { role:'STUDENT', name:'طالب تجريبي', cards:[], programs:[] }

function fixture(nextAccounts: Array<string|null>, options: { delay?:boolean; unavailable?:boolean; suspended?:boolean } = {}) {
  const states: any[] = []
  const refs: Array<{current: unknown}> = []
  const listeners = new Map<string,() => void>()
  const reads: Array<Promise<boolean>> = []
  let release: (() => void) | undefined
  let effect: () => (() => void)
  let cleanup: (() => void) | undefined
  let cursor = 0
  let contexts = 0
  const browser = {
    hidden:false,
    addEventListener(name:string, listener:() => void) { listeners.set(name, listener) },
    removeEventListener(name:string) { listeners.delete(name) },
  }
  const read = async (url:string) => {
    if (url === '/api/auth/me') {
      const id = nextAccounts.shift()
      return Response.json({ user:id ? { id, role:'STUDENT' } : null })
    }
    assert.equal(url,'/api/campus/context')
    const returnRead = ++contexts === 2
    if (returnRead && options.delay) await new Promise<void>(resolve => { release = resolve })
    if (returnRead && options.unavailable) return new Response(null,{status:503})
    return Response.json(returnRead && options.suspended ? {...sampleContext,role:'DISABLED'} : sampleContext)
  }
  const useState = (initial:unknown) => {
    const index=cursor++
    if (!(index in states)) states[index]=initial
    return [states[index], (value:any) => { states[index]=typeof value==='function' ? value(states[index]) : value }]
  }
  const useRef = (value:unknown) => (refs[cursor++] ??= {current:value})
  const useEffect = (next:typeof effect) => { effect=next }
  const build = new Function('useState','useRef','useEffect','retryReadOnReconnect','document','window','fetch','navigator',
    hookSource + '\nreturn useVisitData;')
  const hook = build(useState,useRef,useEffect,(cb:() => Promise<boolean>) => reads.push(cb()),browser,browser,read,{onLine:true})
  const onClear=()=>{}
  const render = () => { cursor=0; return hook(onClear) }
  const run = () => { cleanup?.(); cleanup=effect() }
  return {render,run,reads,release:()=>{ assert.ok(release); release() }, readyToRelease:()=>!!release,
    hide:()=>{browser.hidden=true;listeners.get('visibilitychange')?.()} }
}

test('returning to the same authenticated account keeps the mounted conversation during a slow refresh',async()=>{
  const qa=fixture(['a','a','a','a'],{delay:true})
  qa.render(); qa.run(); await qa.reads[0]
  const before=qa.render()
  before.retryAfterService()
  assert.equal(qa.render().checkingService,true)
  qa.run()
  for (let i=0;i<30 && !qa.readyToRelease();i++) await Promise.resolve()
  assert.equal(qa.render().checkingService,true)
  assert.equal(qa.render().dialogueGeneration,before.dialogueGeneration)
  qa.release(); await qa.reads[1]
  const after=qa.render()
  assert.equal(after.checkingService,false)
  assert.equal(after.dialogueGeneration,before.dialogueGeneration)
  assert.deepEqual(after.data,sampleContext)
  assert.ok(desk.includes('if (checkingService) return <p role="status"'))
  assert.ok(preview.includes('if(talkingTo) retryAfterService(); else retry()'))
  assert.ok(preview.includes('dialogueGeneration, talkingTo.id, program?.id, program?.supervisor, topicId'))
})

test('returning discards the old conversation on account change, invalid session or unreadable context',async()=>{
  for (const [name,ids,options] of [
    ['other account',['a','a','b','b'],{}],
    ['signed out',['a','a',null,null],{}],
    ['changed during the read',['a','a','a','b'],{}],
    ['suspended',['a','a','a','a'],{suspended:true}],
    ['reader failed',['a','a','a','a'],{unavailable:true}],
  ] as const) {
    const qa=fixture([...ids],options)
    qa.render(); qa.run(); await qa.reads[0]
    const before=qa.render()
    before.retryAfterService()
    assert.equal(qa.render().checkingService,true)
    qa.run(); await qa.reads[1]
    const after=qa.render()
    assert.equal(after.checkingService,false,name)
    assert.ok(after.dialogueGeneration>before.dialogueGeneration,name)
    if (name==='other account') assert.deepEqual(after.data,sampleContext)
    else assert.equal(after.data,null,name)
  }
})
