import { expect, test } from 'bun:test'

test('a classroom voice call releases the microphone on hide and cannot restart on focus', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const cleanup=[]
    const react={...await import('react')}
    mock.module('react',()=>({
      ...react,
      useState:v=>[v,()=>{}], useRef:v=>({current:v}),
      useEffect:fn=>{const release=fn();if(release)cleanup.push(release)},
    }))
    const documentEvents=new EventTarget()
    const windowEvents=new EventTarget()
    globalThis.document=Object.assign(documentEvents,{hidden:false})
    globalThis.window=Object.assign(windowEvents,{setTimeout,clearTimeout})
    const {DirectVoice}=await import('./src/components/campus/CampusPeers')
    let resolveMic,calls=0,stops=0,connections=0,closed=0
    const track={stop:()=>stops++}
    const stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
    Object.defineProperty(globalThis,'navigator',{value:{mediaDevices:{getUserMedia:()=>{
      calls++
      return new Promise(resolve=>{resolveMic=resolve})
    }}},configurable:true})
    globalThis.RTCPeerConnection=class {constructor(){connections++}addTrack(){}close(){closed++}}
    const mount=(stopWhenHidden)=>DirectVoice({channel:'qa',initiator:false,share:()=>{},stopWhenHidden})
    const flush=()=>new Promise(resolve=>setImmediate(resolve))
    const hide=()=>{document.hidden=true;document.dispatchEvent(new Event('visibilitychange'))}
    const show=()=>{document.hidden=false;document.dispatchEvent(new Event('visibilitychange'))}
    const unmount=()=>cleanup.splice(0).forEach(fn=>fn())
    hide()
    mount(true)
    assert.equal(calls,0)
    show()
    assert.equal(calls,0)
    unmount()
    mount(true)
    assert.equal(calls,1)
    hide()
    resolveMic(stream)
    await flush()
    assert.equal(stops,1)
    assert.equal(connections,0)
    show()
    assert.equal(calls,1)
    unmount()
    mount(true)
    resolveMic(stream)
    await flush()
    assert.equal(connections,1)
    window.dispatchEvent(new Event('pagehide'))
    assert.equal(stops,2)
    assert.equal(closed,1)
    show()
    assert.equal(calls,2)
    unmount()
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
