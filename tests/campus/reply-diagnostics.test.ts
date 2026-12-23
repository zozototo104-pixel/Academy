import {test} from 'bun:test'
import assert from 'node:assert/strict'
import {replyCounters,readReplyDiagnostics,readCampusMetricRows} from '../../src/lib/campus-metrics-view'

test('only terminal, allowlisted outcomes contribute to diagnostic counters',()=>{
  const basic = {elapsedMs:123,disabled:false}
  for (const [failure, key] of Object.entries({
    retrieval_failed:'retrieval', invention_rejected:'invention', not_found:'missing',
    provider_timeout:'phrasing', campus_deadline:'phrasing', token_rejected:'phrasing', provider_error:'phrasing',
  })) {
    assert.deepEqual(replyCounters({...basic,failure}),{samples:1,elapsedMs:123,[key]:1})
  }
  assert.deepEqual(replyCounters({...basic,failure:'secret@example.com'}),{samples:1,elapsedMs:123})
  assert.deepEqual(replyCounters({...basic,disabled:true}),{samples:1,elapsedMs:123,disabled:1})
  assert.deepEqual(replyCounters({...basic,failure:'provider_error',retrievalFailed:true}),{samples:1,elapsedMs:123,retrieval:1,phrasing:1})
})

test('diagnostics stay scoped to the requested month and office, legacy responses unchanged',()=>{
  const prefix = 'CAMPUS_TOTAL_2026-12_reception_'
  const rows = Object.entries({samples:'2',elapsedMs:'333',invention:'1',message:'private',
    ai:'1',records:'1',retrieval:'-7',disabled:'x',missing:'999999999999999999999999'})
    .map(([key,value])=>({key:prefix+key,value}))
  rows.push({key:'CAMPUS_TOTAL_2026-11_reception_phrasing',value:'777'})
  const result = readReplyDiagnostics('2026-12',['reception','support'],rows)
  assert.deepEqual(result[0],{id:'reception',samples:2,averageMs:167,phrasing:0,retrieval:0,
    invention:1,missing:0,disabled:0})
  assert.equal(result[1].averageMs,null)
  assert.ok(!JSON.stringify(result).includes('private'))
  const legacy = readCampusMetricRows('2026-12',[{id:'reception',label:'الاستقبال'}],rows)
  assert.deepEqual(legacy.totals,{visit:0,ai:1,records:1})
})

test('diagnostic detail stays behind the existing admin check',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let admin=false, reads=0, ticketReads=0
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>({role:admin?'ADMIN':'STUDENT'})}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({month:()=> '2026-12'}))
    mock.module('@/lib/db',()=>({db:{humanHandoffRequest:{groupBy:async args=>{
      ticketReads++
      assert.equal(args.where.source,'CAMPUS')
      assert.ok(args.where.sourceRef.in.includes('reception'))
      assert.equal(args.where.createdAt.gte.toISOString(),'2026-12-01T00:00:00.000Z')
      assert.equal(args.where.createdAt.lt.toISOString(),'2027-01-01T00:00:00.000Z')
      assert.deepEqual(args.by,['sourceRef','status'])
      assert.deepEqual(args._count,{_all:true})
      if(ticketReads===2) throw new Error('unavailable')
      return [{sourceRef:'reception',status:'NEW',_count:{_all:2}},
        {sourceRef:'reception',status:'CLOSED',_count:{_all:1}},
        {sourceRef:'sensitive',status:'CLOSED',_count:{_all:90}}]
    }},setting:{findMany:async args=>{
      reads++
      const keys=args.where.key.in
      assert.ok(keys.includes('CAMPUS_TOTAL_2026-12_reception_retrieval'))
      assert.ok(keys.every(key=>/_(ai|records|visit|samples|elapsedMs|retrieval|phrasing|invention|disabled|missing)$/.test(key)))
      return [{key:'CAMPUS_TOTAL_2026-12_reception_retrieval',value:'4'},
        {key:'CAMPUS_TOTAL_2026-12_reception_message',value:'sensitive'}]
    }}}}))
    const {GET}=await import('./src/app/api/campus/metrics/route')
    const request=new Request('https://campus.invalid/api/campus/metrics?diagnostics=1')
    assert.equal((await GET(request)).status,403)
    assert.equal(reads,0)
    assert.equal(ticketReads,0)
    admin=true
    const result=await GET(request)
    assert.equal(result.status,200)
    assert.match(result.headers.get('cache-control'),/no-store/)
    const body=await result.json()
    assert.equal(body.diagnostics.find(d=>d.id==='reception').retrieval,4)
    assert.deepEqual(body.tickets.find(t=>t.id==='reception'),{id:'reception',created:3,closed:1})
    assert.doesNotMatch(JSON.stringify(body),/sensitive/)
    const degraded=await (await GET(request)).json()
    assert.equal(degraded.tickets,null)
    assert.equal(degraded.diagnostics.find(d=>d.id==='reception').retrieval,4)
  `],{cwd:process.cwd(),stderr:'pipe'})
  assert.equal(child.exitCode,0,child.stderr.toString())
})
