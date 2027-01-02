import { describe, expect, test } from 'bun:test'
import { claimCampusStudySubmissionReceipt, isCampusServiceFrameMessage, sendCampusStudySubmissionReceipt } from '../../src/lib/campus-application-receipt'

const origin = 'https://synthetic.test'
const valid = { reference: 'QA-REF', newStudySubmission: true }
function frameHarness() {
  const posted: unknown[][] = []
  const parent = { postMessage: (...args: unknown[]) => posted.push(args) }
  const frame = { name: 'academy-campus-service', parent, location: { origin } } as unknown as Window
  return { frame, posted }
}

describe('campus initial study submission receipt', () => {
  test('confirmed finalize sends only an opaque ID to the same origin', () => {
    const { frame, posted } = frameHarness()
    expect(sendCampusStudySubmissionReceipt(frame, valid, 'qa-a', 'QA-REF')).toBe(true)
    expect(posted).toEqual([[{ type: 'campus:application-finalized', applicationId: 'qa-a' }, origin]])
    expect(JSON.stringify(posted)).not.toContain('QA-REF')
  })
  test.each([
    { reference: 'QA-REF', newStudySubmission: false },
    { reference: 'QA-REF' },
    { newStudySubmission: true },
    { reference: 'QA-OTHER', newStudySubmission: true },
  ])('does not signal non-confirmed, replay, or mismatched finalize %#', (result) => {
    const { frame, posted } = frameHarness()
    expect(sendCampusStudySubmissionReceipt(frame, result, 'qa-a', 'QA-REF')).toBe(false)
    expect(posted).toEqual([])
  })
  test('ordinary top-level or wrong named frame cannot signal a campus receipt', () => {
    const { frame, posted } = frameHarness()
    Object.assign(frame, { name: 'other' })
    expect(sendCampusStudySubmissionReceipt(frame, valid, 'qa-a', 'QA-REF')).toBe(false)
    Object.assign(frame, { name: 'academy-campus-service', parent: frame })
    expect(sendCampusStudySubmissionReceipt(frame, valid, 'qa-a', 'QA-REF')).toBe(false)
    expect(posted).toEqual([])
  })
  test('message failure cannot undo the official successful submission', () => {
    const { frame } = frameHarness()
    Object.assign(frame, { parent: { postMessage: () => { throw new Error('closed parent') } } })
    expect(sendCampusStudySubmissionReceipt(frame, valid, 'qa-a', 'QA-REF')).toBe(false)
  })
  test('same source and origin both required; missing iframe cannot receive', () => {
    const { frame } = frameHarness()
    expect(isCampusServiceFrameMessage({ source: frame, origin }, origin, frame)).toBe(true)
    expect(isCampusServiceFrameMessage({ source: frame, origin: 'https://wrong.test' }, origin, frame)).toBe(false)
    expect(isCampusServiceFrameMessage({ source: {} as Window, origin }, origin, frame)).toBe(false)
    expect(isCampusServiceFrameMessage({ source: null, origin }, origin, null)).toBe(false)
  })
  test('reject malformed receipt, deduplicate repeats, and accept a different application', () => {
    const received = new Set<string>()
    expect(claimCampusStudySubmissionReceipt('campus:application-finalized', received)).toBe(false)
    expect(claimCampusStudySubmissionReceipt({ type: 'campus:application-finalized', applicationId: '../private' }, received)).toBe(false)
    expect(claimCampusStudySubmissionReceipt({ type: 'other', applicationId: 'qa-a' }, received)).toBe(false)
    expect(claimCampusStudySubmissionReceipt({ type: 'campus:application-finalized', applicationId: 'qa-a' }, received)).toBe(true)
    expect(claimCampusStudySubmissionReceipt({ type: 'campus:application-finalized', applicationId: 'qa-a' }, received)).toBe(false)
    expect(claimCampusStudySubmissionReceipt({ type: 'campus:application-finalized', applicationId: 'qa-b' }, received)).toBe(true)
    expect([...received]).toEqual(['qa-a', 'qa-b'])
  })
})
