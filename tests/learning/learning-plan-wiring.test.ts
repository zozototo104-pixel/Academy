import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
describe('optional planning workspace',()=>{
  test('both roles share the same workspace without replacing existing tabs',()=>{
    const admin=readFileSync('src/components/aact/AdminView.tsx','utf8')
    const supervisor=readFileSync('src/components/aact/SupervisorView.tsx','utf8')
    expect(admin).toContain('<LearningPlansWorkspace surface="admin" />')
    expect(admin).toContain('<AdminQualityTab />')
    expect(supervisor).toContain('<LearningPlansWorkspace surface="supervisor" />')
    expect(supervisor).toContain('<SupervisorContentTab />')
  })
  test('planning route has no writes to legacy study and AI entities',()=>{
    const route=readFileSync('src/app/api/learning-plans/route.ts','utf8')
    expect(route).not.toMatch(/\b(?:db|tx)\.(?:program|enrollment|unit|book|exam|programExam|certificate)\.(?:update|create|delete|upsert)/)
    expect(route).toContain('supervisorId: actor.id')
    expect(route).toContain('revision: input.revision')
  })
})
