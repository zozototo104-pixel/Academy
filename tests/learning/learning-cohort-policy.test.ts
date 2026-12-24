import { describe, expect, test } from 'bun:test'
import { canActOnCohort, cohortScheduleErrors, eligibleCohortRegistration } from '../../src/lib/learning-cohort-policy'
const now = new Date('2026-12-05T09:00:00Z')
const date = new Date('2027-01-01T09:00:00Z')
const settings = { startPolicy: 'MINIMUM' as const, planRevision: 3, minimumStudents: 2, maximumStudents: 4, plannedStartAt: null }
const plan = { revision: 3, status: 'APPROVED', supervisorActive: true, programActive: true }
describe('optional cohort planning policy', () => {
  test('counts active eligible registrations, not applications, expired or cross-program registrations', () => {
    const registration = { programId: 'p', status: 'ACTIVE', user: { role: 'STUDENT', status: 'ACTIVE' }, createdAt: new Date('2026-12-01'), academicStartedAt: null, program: { category: 'DIPLOMA' } }
    expect(eligibleCohortRegistration(registration,'p',now)).toBe(true)
    expect(eligibleCohortRegistration(registration,'other',now)).toBe(false)
    expect(eligibleCohortRegistration({...registration,status:'PENDING_PAYMENT'},'p',now)).toBe(false)
    expect(eligibleCohortRegistration({...registration,status:'SUPERVISOR_ASSIGNED'},'p',now)).toBe(false)
    expect(eligibleCohortRegistration({...registration,status:'COMPLETED'},'p',now)).toBe(false)
    expect(eligibleCohortRegistration({...registration,createdAt:new Date('2026-01-01')},'p',now)).toBe(false)
    expect(eligibleCohortRegistration({...registration,user:{role:'STUDENT',status:'DISABLED'}},'p',now)).toBe(false)
  })
  test('only assigned supervisor may recommend, only admin controls roster and approval', () => {
    const admin = { role: 'ADMIN', id: 'a' }, supervisor = { role: 'SUPERVISOR', id: 's' }
    expect(canActOnCohort(admin,'s','COLLECTING','recommend')).toBe(false)
    expect(canActOnCohort(supervisor,'s','COLLECTING','recommend')).toBe(true)
    expect(canActOnCohort(supervisor,'other','COLLECTING','recommend')).toBe(false)
    expect(canActOnCohort(supervisor,'s','COLLECTING','add')).toBe(false)
    expect(canActOnCohort(supervisor,'s','RECOMMENDED','approve')).toBe(false)
    expect(canActOnCohort(admin,'s','RECOMMENDED','approve')).toBe(true)
    expect(canActOnCohort(admin,'s','CANCELLED','add')).toBe(false)
    expect(canActOnCohort(admin,'s','CANCELLED','refund')).toBe(true)
    expect(canActOnCohort(supervisor,'s','CANCELLED','refund')).toBe(false)
  })
  test('rechecks counts, current approved plan, active staff and time before recommendation and approval', () => {
    expect(cohortScheduleErrors(settings,2,2,date,plan,now)).toEqual([])
    expect(cohortScheduleErrors(settings,1,2,date,plan,now)).toContain('minimumStudents')
    expect(cohortScheduleErrors(settings,2,3,date,plan,now)).toContain('ineligibleRegistration')
    expect(cohortScheduleErrors(settings,5,5,date,plan,now)).toContain('maximumStudents')
    expect(cohortScheduleErrors(settings,2,2,date,{...plan,revision:4},now)).toContain('planRevision')
    expect(cohortScheduleErrors(settings,2,2,date,{...plan,supervisorActive:false},now)).toContain('inactive')
    expect(cohortScheduleErrors(settings,2,2,now,plan,now)).toContain('scheduledStartAt')
    expect(cohortScheduleErrors({...settings,startPolicy:'DATE',minimumStudents:null,plannedStartAt:new Date('2027-02-01')},2,2,date,plan,now)).toContain('scheduledStartAt')
  })
})
