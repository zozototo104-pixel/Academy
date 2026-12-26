import { expect, test } from 'bun:test'
import {
  CAMPUS_STAFF_DATA_MAP, CAMPUS_STATION_OWNERS, CAMPUS_CARD_READER_SCOPES, CAMPUS_SERVICE_FIELDS, staffCardAllowsCandidate,
  staffOwnerOfTool, staffReferralFact,
} from '../../src/lib/campus-staff-data-map'
import { CAMPUS_TOOL_NAMES } from '../../src/lib/campus-agent'
import { directory, halls } from '../../src/components/campus/campus-data'

// Haris's staff data map: every tool has exactly one owning desk, every
// speaking desk and station is in the map, and an out-of-specialty
// question directs the asker to the owning office.
test('every campus tool has exactly one owning desk in the map', () => {
  const owned = CAMPUS_STAFF_DATA_MAP.flatMap(entry => entry.tools)
  expect([...owned].sort()).toEqual([...CAMPUS_TOOL_NAMES].sort())
  expect(new Set(owned).size).toBe(owned.length)
  for (const entry of CAMPUS_STAFF_DATA_MAP) {
    expect(entry.source.length).toBeGreaterThan(0)
    expect(entry.models.length).toBeGreaterThan(0)
    expect(entry.accountBindingAr.length).toBeGreaterThan(0)
    expect(entry.actionsAr.length).toBeGreaterThan(0)
  }
})

test('the shared card policy covers every tool and defaults only to the owning authorized role',()=>{
  expect(Object.keys(CAMPUS_CARD_READER_SCOPES).sort()).toEqual([...CAMPUS_TOOL_NAMES].sort())
  expect(Object.keys(CAMPUS_SERVICE_FIELDS).sort()).toEqual([...CAMPUS_TOOL_NAMES].sort())
  for(const tool of ['finance.invoices','scholarships.status','admissions.status','program.progress','exams.list'])
    for(const role of ['GUEST','VISITOR','UNVERIFIED','DISABLED','SUPERVISOR','ADMIN'])
      expect(staffCardAllowsCandidate(tool,role)).toBeFalse()
  expect(staffCardAllowsCandidate('programs.catalog','GUEST')).toBeTrue()
  expect(staffCardAllowsCandidate('supervisor.students','SUPERVISOR')).toBeTrue()
  expect(staffCardAllowsCandidate('supervisor.students','ADMIN')).toBeFalse()
  expect(staffCardAllowsCandidate('admin.transactions','ADMIN')).toBeTrue()
  expect(staffCardAllowsCandidate('admin.transactions','SUPERVISOR')).toBeFalse()
  for(const tool of ['today.tasks','exams.attempts','exams.appeal_eligibility','director.case','library.search','library.explain','support.access_help','admissions.application_help'])
    for(const role of ['STUDENT','SUPERVISOR','ADMIN','VISITOR','GUEST'])expect(staffCardAllowsCandidate(tool,role)).toBeFalse()
})

test('every speaking desk and hall station is covered by the map', () => {
  const desks = new Set(CAMPUS_STAFF_DATA_MAP.map(entry => entry.desk))
  for (const person of directory) {
    const desk = person.id === 'faculty-exams' ? 'exams-appeals' : person.id
    expect(desks.has(desk as never)).toBe(true)
  }
  for (const hall of halls) {
    const owner = CAMPUS_STATION_OWNERS[hall.id]
    expect(owner).toBeDefined()
    expect(desks.has(owner)).toBe(true)
  }
  expect(desks.has('library')).toBe(true)
  expect(desks.has('director-office')).toBe(true)
})

test('exams desk owns appeal eligibility from the official exam record', () => {
  const owner = staffOwnerOfTool('exams.appeal_eligibility')
  expect(owner?.desk).toBe('exams-appeals')
  expect(owner?.models).toContain('ReopenAppeal')
  expect(staffOwnerOfTool('director.case')?.desk).toBe('director-office')
  expect(staffOwnerOfTool('finance.invoices')?.desk).toBe('finance-scholarships')
})

test('out-of-specialty question refers to the owning office, own desk does not', () => {
  const referral = staffReferralFact('reception', ['exams.appeal_eligibility', 'reviews.status'])
  expect(referral?.value).toContain('مسؤولة الامتحانات والالتماسات')
  expect(referral?.value).toContain('توجّه إلى مكتب')
  expect(staffReferralFact('exams-appeals', ['exams.appeal_eligibility'])).toBeUndefined()
  // Agenda and account identity are cross-desk by design.
  expect(staffReferralFact('finance-scholarships', ['today.tasks', 'account.context']))
    .toBeUndefined()
  const director = staffReferralFact('reception', ['director.case'])
  expect(director?.value).toContain('إلى مكتب الدكتور محمد')
  const mixed = staffReferralFact('reception', ['supervisor.notes', 'lectures.schedule', 'director.case'])
  expect(mixed?.value).toContain('إلى مكتب مشرف البرنامج ومكتب المحاضِرة ومكتب الدكتور محمد')
  expect(mixed?.value).not.toContain('مكتب مكتب')
  expect(staffReferralFact('reception', ['library.search'])?.value).toContain('إلى المكتبة العامة')
})

test('referral remains optional and does not assert that a denied or unavailable invoice was read', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'finance.invoices'}],excluded:[]})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(x=>x[0])
      return 'النتيجة: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply,financeFactsToTypedFacts}=await import('./src/lib/campus-agent')
    const read={status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'DEMO-ONLY',programId:'p',
      purpose:'TUITION',paymentStatus:'UNPAID',proofStatus:null,amountCents:45600,currency:'USD',refundStatus:null}]}
    for(const [value, expected] of [[{status:'not_accessible'},'غير متاحة'],[{status:'unavailable'},'تعذّرت قراءة'],[read,'456.00']]){
      const out=await composeCampusReply({desk:'reception',question:'كم فاتورتي؟'},
        {desk:'reception',intent:'payment-history',actions:[],answer:'غير متاح'},undefined,
        {askerRole:'STUDENT',toolExecutor:async plan=>financeFactsToTypedFacts(value,plan)})
      assert.equal(out.source,'ai')
      assert.ok(out.answer.includes(expected),out.answer)
      assert.match(out.answer,/للمتابعة عند الحاجة.*مكتب مسؤولة الدفع والمنح/)
      assert.doesNotMatch(out.answer,/الجواب أعلاه من سجل/)
      if(value.status!=='ok') assert.doesNotMatch(out.answer,/456|DEMO-ONLY/)
    }
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
