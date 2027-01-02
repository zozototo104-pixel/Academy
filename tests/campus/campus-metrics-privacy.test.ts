import { expect, test } from 'bun:test'
import { readCampusMetricRows } from '../../src/lib/campus-metrics-view'
test('campus diagnostics includes only known monthly aggregate counters', () => {
  const out=readCampusMetricRows('2026-12',[{id:'reception',label:'استقبال'},{id:'advisor',label:'مشرف'}],[
    { key:'CAMPUS_TOTAL_2026-12_reception_ai', value:'7' },
    { key:'CAMPUS_TOTAL_2026-12_advisor_records', value:'4' },
    { key:'CAMPUS_TOTAL_2026-12_advisor_ai', value:'-1' },
    { key:'CAMPUS_TOTAL_2026-11_reception_ai', value:'99' },
    { key:'CAMPUS_TOTAL_2026-12_reception_message', value:'نص خاص' },
    { key:'CAMPUS_TOTAL_2026-12_other_ai', value:'100' },
  ])
  expect(out.totals).toEqual({visit:0,ai:7,records:4})
  expect(JSON.stringify(out)).not.toContain('نص خاص')
})
test('campus diagnostics rejects non-admin before reading metrics and selects disjoint counter keys only', () => {
  const run=Bun.spawnSync([process.execPath,'-e',`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let role='STUDENT', reads=0
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>role?{role}:null}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({month:()=> '2026-12'}))
    mock.module('@/lib/db',()=>({db:{setting:{findMany:async args=>{
      reads++
      assert.deepEqual(args.select,{key:true,value:true})
      assert.ok(args.where.key.in.every(key=>/^CAMPUS_TOTAL_2026-12_.+_(visit|ai|records)$/.test(key)))
      assert.equal(new Set(args.where.key.in).size,args.where.key.in.length)
      return [
        {key:'CAMPUS_TOTAL_2026-12_reception_ai',value:'7'},
        {key:'CAMPUS_TOTAL_2026-12_faculty-exams_ai',value:'3'},
        {key:'CAMPUS_TOTAL_2026-12_faculty-exams_records',value:'2'},
      ]
    }}}}))
    const { GET }=await import('./src/app/api/campus/metrics/route')
    for (role of [null,'STUDENT','SUPERVISOR']) assert.equal((await GET(new Request('https://local.invalid/api/campus/metrics'))).status,403)
    assert.equal(reads,0)
    role='ADMIN'
    const response=await GET(new Request('https://local.invalid/api/campus/metrics'))
    assert.equal(response.status,200)
    assert.equal(reads,1)
    assert.match(response.headers.get('cache-control'),/no-store/)
    const body=await response.json()
    assert.equal(body.totals.ai,10)
    assert.equal(body.totals.records,2)
    assert.equal(body.offices.filter(office=>office.id==='faculty-exams').length,1)
    assert.deepEqual(Object.keys(body),['month','offices','totals'])
  `],{cwd:process.cwd()})
  expect({code:run.exitCode,stderr:run.stderr.toString()}).toEqual({code:0,stderr:''})
})
