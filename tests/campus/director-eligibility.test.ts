import { describe, expect, test } from 'bun:test'
import { directorCases, directorPreviewEnabled } from '../../src/lib/campus-director-eligibility'

const decidedAt = new Date('2026-12-20T10:00:00Z')
const admission = { id: 'admission-a', programId: 'program-a' }
const enrollment = { id: 'enrollment-a', programId: 'program-a' }
const installment = { id: 'installment-a', admissionId: admission.id, programId: admission.programId, decidedAt, status: 'REJECTED' }
const appeal = { id: 'appeal-a', enrollmentId: enrollment.id, programId: enrollment.programId, semester: 1, unitId: null, decidedAt, status: 'REJECTED' }

describe('director preview eligibility', () => {
  test('requires both Preview and an explicit flag; never turns on in Production', () => {
    expect(directorPreviewEnabled({ VERCEL_ENV: 'preview', AACT_CAMPUS_DIRECTOR_QA: 'true' })).toBe(true)
    expect(directorPreviewEnabled({ VERCEL_ENV: 'production', AACT_CAMPUS_DIRECTOR_QA: 'true' })).toBe(false)
    expect(directorPreviewEnabled({ VERCEL_ENV: 'preview' })).toBe(false)
    expect(directorPreviewEnabled({})).toBe(false)
  })

  test('a verified applicant can qualify from a documented rejection without enrollment', () => {
    expect(directorCases([installment], [], [admission], [])).toEqual([
      { caseId: installment.id, type: 'INSTALLMENT_REJECTED', programId: admission.programId, decidedAt: decidedAt.toISOString() },
    ])
  })

  test('a documented semester rejection is eligible without exposing the explanation or grade', () => {
    const source = { ...appeal, reason: 'private', grade: 59 }
    expect(directorCases([], [source], [], [enrollment])).toEqual([
      { caseId: appeal.id, type: 'REOPEN_REJECTED', programId: enrollment.programId, semester: 1, decidedAt: decidedAt.toISOString() },
    ])
  })

  test('records from a different admission, enrollment or program do not qualify', () => {
    expect(directorCases([installment], [appeal], [], [])).toEqual([])
    expect(directorCases([{ ...installment, programId: 'other' }], [{ ...appeal, programId: 'other' }], [admission], [enrollment])).toEqual([])
  })

  test('an undecided or undocumented record is not a rejection', () => {
    expect(directorCases([{ ...installment, decidedAt: null }], [{ ...appeal, status: 'PENDING' }], [admission], [enrollment])).toEqual([])
  })

  test('new decisions suppress an old refusal in their own scope, not in another unit', () => {
    const approved = { ...installment, id: 'approval', status: 'APPROVED' }
    const pending = { ...appeal, id: 'pending', status: 'PENDING' }
    const unit = { ...appeal, id: 'other-unit', unitId: 'unit-1' }
    expect(directorCases([approved, installment], [pending, appeal, unit], [admission], [enrollment]).map(row => row.caseId)).toEqual(['other-unit'])
  })
})
