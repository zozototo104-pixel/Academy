import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// Haris 2026-12-21 15:00: «بدي الذكاء اللي يرد» و«ما بدي ردود جاهزة».
// The visible answer must be actual AI phrasing (source ai). A records /
// ready answer is an emergency only, must name the failure, and is never
// counted as success.

test('provider failure yields a short honest emergency, not a ready answer in disguise', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{calls++;throw new Error('TEXT_AI_ROUTER_NOT_CONFIGURED')}}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'finance-scholarships',intent:'pay',actions:[],
      answer:'فاتورتك بمبلغ 1200 دولار والمتبقي 1200 دولار.'}
    const out=await composeCampusReply({desk:'finance-scholarships',question:'كم المتبقي؟'},reply)
    assert.equal(out.source,'records')
    assert.match(out.answer,/تعذّر|تعذر/)
    assert.match(out.answer,/ذكاء/)
    assert.doesNotMatch(out.answer,/1200/)
    assert.ok(out.answer.length<220)
    assert.ok(calls>=1)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('composer retries phrasing before any emergency fallback', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      if(calls===1) return 'جواب عام بلا حقائق.'
      return 'المتبقي عليك '+tokens.join(' و')+' بحسب سجلك.'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'finance-scholarships',intent:'pay',actions:[],
      answer:'فاتورتك بمبلغ 1200 دولار والمتبقي 1200 دولار.'}
    const out=await composeCampusReply({desk:'finance-scholarships',question:'كم المتبقي؟'},reply)
    assert.equal(out.source,'ai')
    assert.match(out.answer,/1200/)
    assert.equal(calls,2)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('saved-settings Gemini key is enough through the existing panel mechanism', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const db={
      aiUsageLog:{create:async()=>({})},
      user:{findUnique:async()=>null},
      keyRateWindow:{upsert:async()=>({}),findUnique:async()=>({count:1})},
      setting:{findMany:async()=>[],findUnique:async()=>null,upsert:async()=>({})},
    }
    mock.module('@/lib/db',()=>({db}))
    delete process.env.GEMINI_API_KEY
    delete process.env.GEMINI_API_KEYS
    delete process.env.GEMINI_TEXT_MODEL
    const seen=[]
    globalThis.fetch=async(input,init)=>{
      seen.push(String(input))
      assert.match(String(input),/generativelanguage\\.googleapis\\.com/)
      assert.ok(!JSON.stringify(init).includes('PRIVATE_FACT'))
      return Response.json({candidates:[{content:{parts:[{text:'صياغة ذكاء'}]}}]})
    }
    const {textAiComplete,__setTextAiSettingStoreForTests,__resetTextAiStateForTests}=await import('./src/lib/text-ai')
    __resetTextAiStateForTests()
    __setTextAiSettingStoreForTests({
      async read(keys){return Object.fromEntries(keys.map(k=>[k,k==='GEMINI_API_KEY'?'qa-saved-gemini-key':k==='AI_PROVIDER_FALLBACK_ORDER'?'GEMINI':'']))},
      async write(){},async delete(){},async scan(){return{}},
    })
    const out=await textAiComplete({
      system:'نظام',history:[{role:'user',text:'سؤال {{F1}}'}],purpose:'CHAT',
      deadlineMs:Date.now()+10000,
    })
    assert.equal(out,'صياغة ذكاء')
    assert.equal(seen.filter(u=>u.includes('generateContent')).length,1)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('admin at reception and administration gets AI phrasing, not the numbers stack', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
    mock.module('@/lib/campus-hub',()=>({
      deskProfile:async()=>({voice:false,ai:true,faq:[],instructions:''}),
      countCampus:async()=>null,
    }))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>null,automaticVoice:async()=>false}))
    let currentReply=null
    mock.module('@/lib/supervisor-records',()=>({
      supervisorRecords:async()=>({
        context:{role:'ADMIN',admin:true,name:'إدارة اختبار المقر 247',programs:[],staffFacts:{}},
        reply:currentReply,
      }),
    }))
    mock.module('@/lib/platform-agent',()=>({
      buildCampusPublicKnowledge:async()=>'',
      buildPlatformAgentSystem:()=>'نظام',
    }))
    let calls=0,adminReads=0,adminAvailable=false
    // The aggregate reader is deliberately unavailable: navigation to a
    // verified admin's own monitor must not depend on reading counts.
    mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFacts:async()=>{
      adminReads++;return adminAvailable?{status:'ok',counts:{activeStudents:12,activeSupervisors:2,
        activeCampusVisitors:3,openPrograms:4,graduatedEnrollments:5,pendingAdmissions:0,documentsNeedReplacement:0,
        unassignedHumanAdmissions:0,collectingCohorts:0,submittedLearningPlans:0,unpaidInvoices:0,
        pendingPaymentProofs:0,verifiedWaiversPendingApproval:0,pendingRefundRequests:0,pendingInstallmentAppeals:0,
        pendingExtensionRequests:0,pendingReopenAppeals:0,pendingUnitGradeReviews:0,pendingFinalGradeReviews:0,
        activeThesisSubmissions:0,pendingResearchSubmissions:0,openCampusTickets:0,activeDirectorBookings:0,
        pendingDirectorRecommendations:0}}:{status:'not_accessible'}
    }}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      assert.ok(!/إدارة اختبار المقر 247/.test(JSON.stringify(opts)))
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'بحسب سجل اليوم '+tokens.join('، ')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(desk,question)=>{
      const res=await POST(new Request('https://campus.invalid/api/campus/talk',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({desk,question}),
      }))
      return res.json()
    }
    currentReply={desk:'reception',intent:'staff',actions:[],answer:'طلبات الالتحاق المعلقة 0 · الفواتير غير المسددة 0'}
    const today=await ask('reception','شو وضع المقر اليوم')
    assert.equal(today.source,'ai')
    currentReply={desk:'administration',intent:'staff',actions:[],answer:'لا مشاكل مفتوحة ظاهرة في السجل'}
    const problems=await ask('administration','هل في مشاكل')
    assert.equal(problems.source,'ai')
    currentReply={desk:'administration',intent:'monitor',hallId:'study-hall',actions:[],
      answer:'أهلًا إدارة اختبار المقر 247، حسابك إداري. افتح قاعة المذاكرة واختر الطالب لمتابعة نشاطه الحالي.'}
    const beforeMonitor=adminReads
    const monitor=await ask('reception','بدي أتابع الطلاب')
    assert.equal(monitor.source,'ai')
    assert.equal(adminReads,beforeMonitor,'navigation must not read unrelated aggregate records')
    assert.equal(monitor.hallId,'study-hall')
    assert.doesNotMatch(monitor.answer,/معاملات الإدارة غير متاحة|فاتورة/)
    const noReport=await ask('reception','بدي أفتح قاعة المذاكرة بلا تقرير')
    assert.equal(adminReads,beforeMonitor,'negated statistics do not trigger a reader')
    assert.equal(noReport.source,'ai')

    adminAvailable=true
    const stats=await ask('reception','كم عدد الطلاب؟')
    assert.equal(adminReads,beforeMonitor+1,'a requested count still reads the official source')
    assert.equal(stats.source,'ai')
    assert.match(stats.answer,/12 طالب نشط/)
    assert.ok(calls>=4)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('reception admin reply survives a provider slower than the old campus cutoff', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let sent=''
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      sent=JSON.stringify(opts)
      assert.ok(opts.deadlineMs-Date.now()>50000,'campus deadline must leave room for auto setup, one provider attempt and router transition')
      await new Promise(resolve=>setTimeout(resolve,14000))
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return 'وضع المقر الآن بحسب السجل: '+tokens.join('، ')+'.'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'reception',intent:'staff',actions:[],
      answer:'طلبات الالتحاق المعلقة 7 · الفواتير غير المسددة 3'}
    const out=await composeCampusReply(
      {desk:'reception',question:'شو وضع المقر الان'},reply,undefined,
      {privateValues:['إدارة اختبار خاصة']})
    assert.equal(out.source,'ai')
    assert.match(out.answer,/طلبات الالتحاق المعلقة 7/)
    assert.doesNotMatch(sent,/طلبات الالتحاق المعلقة 7|إدارة اختبار خاصة|شو وضع المقر الان/)
    assert.match(sent,/\\{\\{F1\\}\\}/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)

  const desk = readFileSync('src/components/campus/CampusDesk.tsx', 'utf8')
  const route = readFileSync('src/app/api/campus/talk/route.ts', 'utf8')
  expect(desk).toContain('CAMPUS_REPLY_CLIENT_TIMEOUT_MS')
  expect(route).toContain('export const maxDuration = 60')
}, 20_000)

test('phrasing diagnostics name only the safe failure class', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const logs=[]
    const originalWarn=console.warn
    console.warn=(...args)=>logs.push(JSON.stringify(args))
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{
      calls++
      if(calls===1) return 'جواب بلا رموز.'
      return 'المبلغ 999 دولار {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'reception',intent:'staff',actions:[],answer:'حقيقة خاصة 123'}
    const out=await composeCampusReply({desk:'reception',question:'شو وضع المقر الان'},reply)
    console.warn=originalWarn
    assert.equal(out.source,'records')
    assert.match(logs.join('\\n'),/token_rejected/)
    assert.match(logs.join('\\n'),/invention_rejected/)
    assert.doesNotMatch(logs.join('\\n'),/شو وضع المقر|حقيقة خاصة|123|999/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('staff status retry keeps typed fact slots without the conflicting catalog prompt without the conflicting catalog prompt', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0, sent=''
    mock.module('@/lib/platform-agent',()=>({
      buildCampusPublicKnowledge:async()=>'CATALOG_MARKER',
      buildPlatformAgentSystem:()=>'لا تعرض أكواد داخلية CATALOG_MARKER',
    }))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      sent+=JSON.stringify(opts)+'\\n'
      if(calls===1) return 'وضع المقر مستقر الآن.'
      return 'وضع المقر الآن بحسب السجل: {{F2}} ثم {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'reception',intent:'staff',actions:[],
      answer:'1) بلاغات المقر المفتوحة 2\\n2) الحاضرون الآن 5'}
    const out=await composeCampusReply(
      {desk:'reception',question:'شو وضع المقر الان'},reply,undefined,
      {privateValues:['إدارة خاصة']})
    assert.equal(out.source,'ai')
    assert.match(out.answer,/بلاغات المقر المفتوحة 2/)
    assert.match(out.answer,/الحاضرون الآن 5/)
    assert.doesNotMatch(sent,/CATALOG_MARKER|لا تعرض أكواد داخلية|بلاغات المقر المفتوحة 2|إدارة خاصة/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
