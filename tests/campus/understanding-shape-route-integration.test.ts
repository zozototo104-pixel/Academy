/// <reference types="bun-types" />
import { test, expect } from 'bun:test'

// شاهد تكاملي عبر مسار الرد الحقيقي (src/app/api/campus/talk/route.ts):
// بند غير صالح الشكل يجب ألا يستدعي مصدرًا ولا يكتب، وألا ينتج فعلًا،
// مع بقاء الحساب الاصطناعي وصلاحياته فقط. لا مزود حي: كل النماذج محاكاة.

test('the talk route never reads a source for a shape-invalid decision', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ ai:true, voice:false, instructions:'', faq:[] }),
      countCampus: async () => null,
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/auth', () => ({
      getSessionUserForStatus: async () => ({ id:'qa-student', status:'ACTIVE', role:'STUDENT',
        email:'qa-student@campus.invalid', emailVerifiedAt:new Date('2026-01-01T00:00:00Z') }),
      getCurrentUser: async () => ({ id:'qa-student', role:'STUDENT' }),
    }))
    let recordReads = 0
    mock.module('@/lib/supervisor-records', () => ({ supervisorRecords: async () => {
      recordReads++
      return { context:{name:null,role:'STUDENT',programs:[],cards:[]}, reply:{desk:'finance-scholarships',intent:'unknown',answer:'',actions:[]} }
    }}))
    mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async () => {
      recordReads++
      return { context:{name:null,role:'STUDENT',programs:[],cards:[]},
        binding:{actorId:'qa-student',role:'STUDENT',publicProgramIds:[],enrolled:[],admissions:[]}, minimalBinding:true }
    }}))
    mock.module('@/lib/campus-context', () => ({ readCampusContext: async () => ({name:null,role:'STUDENT',programs:[],cards:[]}) }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => 'OFFICIAL',
      buildPlatformAgentSystem: (role, data) => role + ' ' + data,
    }))
    let shapeInvalid = true
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async input => {
      if (input.system.includes('عقل فهم واحد')) {
        const q = JSON.parse(input.history[0].text).question
        const base = { index:1, text:q, polarity:'positive', owner:'self', scope:'account',
          service:'finance.invoices', confidence:0.9, parameters:{ field:'current_invoice' } }
        const decision = shapeInvalid ? { ...base, student:'S-1' } : base
        return JSON.stringify({ mode:'tools', decisions:[decision] })
      }
      return 'حسب سجلك الرسمي، ما في فاتورة مستحقة الآن.'
    }}))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = () => POST(new Request('https://campus.invalid/api/campus/talk', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ desk:'finance-scholarships', question:'شو وضع فاتورتي؟' }),
    })).then(r => r.json())

    const invalid = await ask()
    assert.equal(invalid.reason, 'understanding_invalid')
    assert.equal(recordReads, 0, 'no source read for a shape-invalid decision')
    assert.deepEqual(invalid.actions, [])

    shapeInvalid = false
    const control = await ask()
    assert.notEqual(control.reason, 'understanding_invalid')
    assert.ok(recordReads > 0, 'the harness does read records for a clean decision')
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
