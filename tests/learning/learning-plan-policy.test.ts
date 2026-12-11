import { describe, expect, test } from 'bun:test'
import { canReadLearningPlan, canActOnLearningPlan, learningPlanSettingsErrors, learningPlanReviewErrors, type LearningPlan } from '../../src/lib/learning-plan-policy'

const plan: LearningPlan = {
  supervisorId: 'supervisor-a', teachingMode: 'HUMAN_LED', contentPolicy: 'PROGRESSIVE',
  startPolicy: 'MINIMUM', minimumStudents: 10, maximumStudents: 20, plannedStartAt: null,
  outline: 'Plan for lectures', assessmentPlan: 'Instructor exams', status: 'DRAFT',
}
const admin = { id: 'admin', role: 'ADMIN' }
const owner = { id: 'supervisor-a', role: 'SUPERVISOR' }
const outsider = { id: 'supervisor-b', role: 'SUPERVISOR' }
describe('optional flexible-learning plan', () => {
  test('progressive materials require no books or AI generation for plan review', () => {
    expect(learningPlanReviewErrors(plan, true)).toEqual([])
  })
  test('capacity and start mode must be consistent', () => {
    expect(learningPlanSettingsErrors({ ...plan, minimumStudents: 21 })).toContain('capacityOrder')
    expect(learningPlanSettingsErrors({ ...plan, minimumStudents: null })).toContain('minimumStudents')
    expect(learningPlanSettingsErrors({ ...plan, startPolicy: 'DATE', minimumStudents: null })).toContain('plannedStartAt')
    expect(learningPlanSettingsErrors({ ...plan, startPolicy: 'DATE', minimumStudents: null, plannedStartAt: new Date('2027-01-01T00:00:00Z') })).toEqual([])
    expect(learningPlanSettingsErrors({ ...plan, startPolicy: 'IMMEDIATE', minimumStudents: null })).toEqual([])
  })
  test('only assigned supervisor and administrator have shared access', () => {
    expect(canReadLearningPlan(owner, plan)).toBe(true)
    expect(canReadLearningPlan(admin, plan)).toBe(true)
    expect(canReadLearningPlan(outsider, plan)).toBe(false)
    expect(canReadLearningPlan({ id: owner.id, role: 'STUDENT' }, plan)).toBe(false)
    expect(canActOnLearningPlan(outsider, plan, 'outline')).toBe(false)
    expect(canActOnLearningPlan(owner, plan, 'settings')).toBe(false)
    expect(canActOnLearningPlan(owner, plan, 'outline')).toBe(true)
  })
  test('supervisor submits; administrator alone approves; approved plans are locked', () => {
    expect(canActOnLearningPlan(admin, plan, 'submit')).toBe(false)
    expect(canActOnLearningPlan(owner, plan, 'submit')).toBe(true)
    expect(canActOnLearningPlan(admin, plan, 'approve')).toBe(false)
    const submitted = { ...plan, status: 'SUBMITTED' as const }
    expect(canActOnLearningPlan(owner, submitted, 'approve')).toBe(false)
    for (const action of ['approve', 'return', 'reject'] as const) {
      expect(canActOnLearningPlan(admin, submitted, action)).toBe(true)
      expect(canActOnLearningPlan(owner, submitted, action)).toBe(false)
      expect(canActOnLearningPlan(admin, plan, action)).toBe(false)
    }
    expect(canActOnLearningPlan(admin, submitted, 'reopen')).toBe(false)
    expect(canActOnLearningPlan(owner, submitted, 'outline')).toBe(false)
    expect(canActOnLearningPlan(admin, { ...plan, status: 'APPROVED' }, 'reopen')).toBe(true)
    expect(canActOnLearningPlan(admin, { ...plan, status: 'APPROVED' }, 'settings')).toBe(false)
  })
  test('incomplete plan or inactive supervisor cannot be recommended', () => {
    expect(learningPlanReviewErrors({ ...plan, outline: ' ', assessmentPlan: '' }, false)).toEqual(['supervisor', 'outline', 'assessmentPlan'])
  })
})
