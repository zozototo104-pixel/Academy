import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
describe('shared cohort UI and study isolation',()=>{
  test('both surfaces mount cohort controls through the common planning workspace',()=>{
    const workspace=readFileSync('src/components/aact/LearningPlansWorkspace.tsx','utf8')
    expect(workspace).toContain('<LearningCohortsWorkspace')
    const ui=readFileSync('src/components/aact/LearningCohortsWorkspace.tsx','utf8')
    expect(ui).toContain("act('recommend'")
    expect(ui).toContain("act('approve'")
    expect(ui).toContain('admin&&')
    expect(ui).toContain('لا تفعّل أو توقف دراسة أي طالب')
  })
  test('cohort API does not write existing enrollment, AI, grading, or program entities',()=>{
    const route=readFileSync('src/app/api/learning-cohorts/route.ts','utf8')
    expect(route).not.toMatch(/\b(?:db|tx)\.(?:program|enrollment|unit|book|exam|programExam|certificate)\.(?:update|create|delete|upsert)/)
    expect(route).not.toMatch(/\b(?:db|tx)\.payment\.(?:update|delete|upsert)/)
    expect(route).toContain('issueCohortFeeInvoice')
    expect(route).toContain("isolationLevel: 'Serializable'")
    expect(route).toContain('eligibleCohortRegistration')
  })
})
