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

test('direct voice distinguishes mic and ICE failure, tolerates brief disconnect and signals partial gathering', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const cleanup=[],statuses=[],timers=[]
    const react={...await import('react')}
    mock.module('react',()=>({
      ...react,
      useState:v=>[v,msg=>statuses.push(msg)], useRef:v=>({current:v}),
      useEffect:fn=>{const release=fn();if(release)cleanup.push(release)},
    }))
    const documentEvents=new EventTarget(),windowEvents=new EventTarget()
    globalThis.document=Object.assign(documentEvents,{hidden:false})
    globalThis.window=Object.assign(windowEvents,{
      setTimeout:(fn,ms)=>{timers.push({fn,ms,cleared:false});return timers.length},
      clearTimeout:id=>{if(timers[id-1])timers[id-1].cleared=true},
    })
    const {DirectVoice}=await import('./src/components/campus/CampusPeers')
    let stops=0,closes=0,shared,shareCalls=0
    const track={stop:()=>stops++}
    const stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
    const instances=[]
    globalThis.RTCPeerConnection=class {
      constructor(){instances.push(this);this.connectionState='new';this.iceConnectionState='new';this.iceGatheringState='gathering'}
      addTrack(){}
      async createOffer(){return {type:'offer',sdp:'v=0 partial'}}
      async setLocalDescription(d){this.localDescription=d}
      close(){closes++}
    }
    const flush=async()=>{await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r))}
    const share=updater=>{shareCalls++;shared=updater({key:'k',exchange:{id:'e',lines:[],voice:'v'}})}
    Object.defineProperty(globalThis,'navigator',{value:{mediaDevices:{getUserMedia:async()=>{throw Object.assign(new Error(),{name:'NotAllowedError'})}}},configurable:true})
    DirectVoice({channel:'qa',initiator:true,share})
    await flush()
    assert.equal(instances.length,0)
    assert.match(statuses.at(-1),/إذن الميكروفون/)
    cleanup.splice(0).forEach(fn=>fn())
    Object.defineProperty(globalThis,'navigator',{value:{mediaDevices:{getUserMedia:async()=>stream}},configurable:true})
    DirectVoice({channel:'qa2',initiator:true,share})
    await flush()
    const pc=instances[0]
    const gathering=timers.find(t=>t.ms===8000&&!t.cleared)
    assert.ok(gathering)
    gathering.fn()
    assert.equal(shared.exchange.channel,'qa2')
    assert.equal(shared.exchange.description.sdp,'v=0 partial')
    pc.iceGatheringState='complete';pc.onicegatheringstatechange()
    assert.equal(shareCalls,1)
    const initialDeadline=timers.filter(t=>t.ms===30000&&!t.cleared).at(-1)
    pc.connectionState='connecting';pc.iceConnectionState='connected';pc.oniceconnectionstatechange()
    assert.equal(initialDeadline.cleared,false)
    assert.doesNotMatch(statuses.at(-1),/متصل/)
    pc.connectionState='disconnected';pc.onconnectionstatechange()
    assert.equal(stops,0)
    assert.match(statuses.at(-1),/مؤقتًا/)
    const disconnect=timers.filter(t=>t.ms===8000&&!t.cleared).at(-1)
    pc.connectionState='connected';pc.onconnectionstatechange()
    assert.equal(disconnect.cleared,true)
    assert.equal(initialDeadline.cleared,true)
    assert.match(statuses.at(-1),/متصل/)
    pc.iceConnectionState='failed';pc.oniceconnectionstatechange()
    assert.equal(stops,1)
    assert.equal(closes,1)
    assert.match(statuses.at(-1),/مسار صوتي مباشر/)
    cleanup.splice(0).forEach(fn=>fn())
    assert.equal(stops,1);assert.equal(closes,1)
    // Some browsers complete ICE by the time setLocalDescription resolves.
    globalThis.RTCPeerConnection=class extends globalThis.RTCPeerConnection {
      async setLocalDescription(d){this.localDescription=d;this.iceGatheringState='complete'}
    }
    const before=timers.length
    DirectVoice({channel:'qa3',initiator:true,share})
    await flush()
    assert.equal(shared.exchange.channel,'qa3');assert.equal(shareCalls,2)
    assert.deepEqual(timers.slice(before).map(t=>t.ms),[30000])
    cleanup.splice(0).forEach(fn=>fn())
    assert.equal(stops,2);assert.equal(closes,2)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
