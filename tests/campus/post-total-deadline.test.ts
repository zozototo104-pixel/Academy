import { expect, test } from 'bun:test'

// Isolate module mocks and the synthetic clock from other route suites.
test('talk POST shares one deadline from entry through legacy delivery', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import {mock} from 'bun:test'
    globalThis.fetch = async () => { throw Error('unexpected transport') }
    let mode, now, release, trace, profiles
    const timers = new Map()
    const flush = () => new Promise(resolve => setImmediate(resolve))
    async function stage(name) {
      trace.push([name, now])
      if(name === mode) await new Promise(resolve => { release=resolve })
      if(name === 'json' && mode==='edge') now=100000
      if(name === 'json' && mode==='sum') now=60000
      if(name === 'rate' && mode==='sum') now=100001
    }
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
    mock.module('@/lib/db',()=>({db:{}}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>{await stage('session');return null}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>{
      await stage('rate');return mode==='blocked'?new Response(null,{status:429}):null
    }}))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>{await stage('voice');return false}}))
    mock.module('@/lib/campus-hub',()=>({
      deskProfile:async()=>{await stage(++profiles===1?'profile':'target');return {ai:profiles>1,voice:false,faq:[],instructions:''}},
      countCampus:async()=>{await stage('metrics')}
    }))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{
      await stage('records')
      return {context:{name:null,role:'GUEST',cards:[],programs:[]},reply:{desk:'reception',intent:'unknown',answer:'',actions:[]}}
    }}))
    const agent=await import('./src/lib/campus-agent')
    mock.module('@/lib/campus-agent',()=>({...agent,composeCampusReply:async()=>{
      await stage('compose')
      return {answer:'synthetic',source:'ai',actions:[]}
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    Date.now=()=>now
    globalThis.setTimeout=(fn,ms)=>{const id={};timers.set(id,{fn,at:now+ms});return id}
    globalThis.clearTimeout=id=>timers.delete(id)
    const failed=[]
    for (mode of ['ok','blocked','invalid','voiceDenied','json','rate','session','voice','profile','records','target','compose','metrics','edge','sum']) {
      trace=[];now=0;profiles=0;release=null;timers.clear()
      const request=new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'}})
      request.json=async()=>{await stage('json');return mode==='invalid'?{}:{desk:'reception',question:'مرحبا',voice:mode.startsWith('voice')}}
      let response
      const done=POST(request).then(r=>{response=r})
      for(let i=0;i<200&&!response&&!release;i++)await flush()
      if(release){
        now=100000
        for(const {fn,at} of [...timers.values()])if(at<=now)fn()
        await flush()
      }
      const timely=!!response
      if(release){now=105000;release()}
      await done
      await flush()
      const status=({ok:200,blocked:429,invalid:400,voiceDenied:403})[mode]??503
      const body=await response.text()
      const pass=timely && response.status===status && trace.every(([,at])=>at<100000) &&
        (status===200?body.includes('synthetic'):!body.includes('synthetic')) &&
        (status!==503 || mode==='sum'||mode==='edge'||!!release)
      if(!pass)failed.push([mode,timely,response.status,trace])
    }
    console.log(JSON.stringify(failed))
    if(failed.length)process.exit(1)
  `], {stdout:'pipe',stderr:'pipe'})
  expect(child.exitCode, child.stdout.toString()+child.stderr.toString()).toBe(0)
})
