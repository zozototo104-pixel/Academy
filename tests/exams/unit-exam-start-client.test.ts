import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { isOwnedStartedUnit, startUnitAttemptOnce, type UnitExamStartDetail } from '../../src/lib/unit-exam-start-client'
const identity = { examId: 'qa-exam', programId: 'qa-program', ownerId: 'qa-student' }
const stamp = '2026-12-24T10:00:00.000Z'
const started: UnitExamStartDetail = { exam: { id: identity.examId, programId: identity.programId, startedAt: stamp, durationMin: 60, draftScope: { ...identity, examType: 'UNIT', attemptId: 'qa-owned-attempt', startedAtMs: String(new Date(stamp).getTime()) } }, questions: [{ id: 'qa-question' }] }
const preview = { ...started, exam: { ...started.exam, startedAt: null, draftScope: null }, questions: [] }
const defer = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => resolve = r); return { promise, resolve } }

describe('explicit unit exam start, no transport retry', () => {
  test('preview and foreign/mismatched attempt scope never qualify as a running attempt', () => {
    expect(isOwnedStartedUnit(preview, identity)).toBe(false)
    expect(isOwnedStartedUnit(started, identity)).toBe(true)
    for (const wrong of [{ ownerId: 'other' }, { programId: 'other' }, { examId: 'other' }, { startedAtMs: '1' }, { attemptId: '' }, { examType: 'PROGRAM' as const }]) {
      expect(isOwnedStartedUnit({ ...started, exam: { ...started.exam, draftScope: { ...started.exam.draftScope!, ...wrong } } }, identity)).toBe(false)
    }
    expect(isOwnedStartedUnit({ ...started, questions: [] }, identity)).toBe(false)
  })
  test('leaving preview makes no start or read request', async () => {
    let writes = 0; let reads = 0
    expect(await startUnitAttemptOnce({ identity, isCurrent: () => false, post: async () => { writes++; return started }, read: async () => { reads++; return started } })).toBeNull()
    expect(writes).toBe(0); expect(reads).toBe(0)
  })
  test('one explicit POST with a complete owned response, no read retry', async () => {
    let writes = 0; let reads = 0
    expect(await startUnitAttemptOnce({ identity, isCurrent: () => true, post: async () => { writes++; return started }, read: async () => { reads++; return started } })).toEqual(started)
    expect(writes).toBe(1); expect(reads).toBe(0)
  })
  test('lost POST response resolves only by one read of same owned start, no second POST', async () => {
    let writes = 0; let reads = 0
    const result = await startUnitAttemptOnce({ identity, isCurrent: () => true, post: async () => { writes++; throw Error('synthetic lost response') }, read: async () => { reads++; return started } })
    expect(result?.exam.draftScope).toEqual(started.exam.draftScope); expect(result?.exam.startedAt).toBe(stamp); expect(writes).toBe(1); expect(reads).toBe(1)
    await expect(startUnitAttemptOnce({ identity, isCurrent: () => true, post: async () => { writes++; throw Error('uncertain') }, read: async () => { reads++; return preview } })).rejects.toThrow('uncertain')
    expect(writes).toBe(2); expect(reads).toBe(2)
  })
  test('eligibility rejection is not a second attempt; account switch ignores late response', async () => {
    let writes = 0; let reads = 0
    await expect(startUnitAttemptOnce({ identity, isCurrent: () => true, post: async () => { writes++; throw Object.assign(Error('closed window'), { status: 403 }) }, read: async () => { reads++; return started } })).rejects.toThrow('closed window')
    expect(writes).toBe(1); expect(reads).toBe(0)
    let current = true; const response = defer<UnitExamStartDetail>()
    const pending = startUnitAttemptOnce({ identity, isCurrent: () => current, post: () => { writes++; return response.promise }, read: async () => { reads++; return started } })
    current = false; response.resolve(started); expect(await pending).toBeNull(); expect(writes).toBe(2); expect(reads).toBe(0)
  })
  test('campus only opens the official screen; status refresh and arrival never call the start POST', () => {
    const service = readFileSync('src/components/campus/CampusService.tsx', 'utf8')
    const hall = readFileSync('src/components/campus/CampusExam.tsx', 'utf8')
    expect(service).toContain('فتح الشاشة لا يبدأ محاولة جديدة')
    expect(service).toContain('if(href.startsWith("/exam/")&&!window.confirm(')
    expect(hall).toContain('معاينة اختبار الوحدة')
    expect(hall).toContain('href={"/exam/"+encodeURIComponent(u.examId)}')
    for (const source of [service,hall]) expect(source).not.toContain('/api/exam/detail')
  })
})
