import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { admissionDecisionDialog, agentDecisionDialog, runAdminSensitiveAction } from '../../src/lib/admin-sensitive-actions'

const admission = { fullName: 'طالب اصطناعي', reference: 'QA-REF', program: 'برنامج اختبار', isStudyProgram: true }
const agent = { orgName: 'جهة اختبار', repName: 'ممثل اصطناعي', email: 'agent@aact.test', kind: 'ACCREDITATION' }
const defer = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => { resolve = r })
  return { promise, resolve }
}

describe('explicit admin decisions', () => {
  test('every admission action identifies the same selected reference and consequence', () => {
    for (const status of ['AWAITING_TUITION', 'RESULT_APPROVED', 'CERTIFIED', 'REJECTED', 'UNDER_REVIEW']) {
      const dialog = admissionDecisionDialog(admission, status)
      expect(dialog.description).toContain(admission.fullName)
      expect(dialog.description).toContain(admission.reference)
      expect(dialog.description).toContain(admission.program)
      expect(dialog.confirmLabel.startsWith('تأكيد ')).toBe(true)
    }
    expect(admissionDecisionDialog(admission, 'AWAITING_TUITION').description).toContain('فاتورة الرسوم الدراسية')
    expect(admissionDecisionDialog({ ...admission, isStudyProgram: false }, 'RESULT_APPROVED').description).toContain('فاتورة الخدمة')
    expect(admissionDecisionDialog(admission, 'CERTIFIED').description).toContain('الشهادة الرسمية')
    expect(admissionDecisionDialog(admission, 'REJECTED').tone).toBe('danger')
  })
  test('agency/accreditation confirmation identifies the applicant, decision, and relevant consequence', () => {
    for (const action of ['APPROVED', 'REJECTED', 'ISSUE_CERTIFICATE'] as const) {
      const dialog = agentDecisionDialog(agent, action)
      for (const value of [agent.orgName, agent.repName, agent.email]) expect(dialog.description).toContain(value)
      expect(dialog.confirmLabel.startsWith('تأكيد ')).toBe(true)
    }
    expect(agentDecisionDialog({ ...agent, kind: 'AGENCY' }, 'APPROVED').description).toContain('وكالة')
    expect(agentDecisionDialog(agent, 'ISSUE_CERTIFICATE').description).toContain('تسوية الرسوم')
  })
  test('no write before an explicit affirmative decision; cancel releases lock', async () => {
    const lock = { current: false }; const decision = defer<boolean>(); const writes: string[] = []
    const first = runAdminSensitiveAction(lock, { isCurrent: () => true, confirm: () => decision.promise, execute: async () => { writes.push('A') } })
    expect(lock.current).toBe(true); expect(writes).toEqual([])
    decision.resolve(false); expect(await first).toBe('cancelled'); expect(writes).toEqual([]); expect(lock.current).toBe(false)
    expect(await runAdminSensitiveAction(lock, { isCurrent: () => true, confirm: async () => true, execute: async () => { writes.push('A') } })).toBe('executed')
    expect(writes).toEqual(['A'])
  })
  test('rapid duplicate or another decision cannot replace the pending approval or in-flight mutation', async () => {
    const lock = { current: false }; const decision = defer<boolean>(); const write = defer<void>(); let confirms = 0; let writes = 0
    const op = { isCurrent: () => true, confirm: () => { confirms++; return decision.promise }, execute: () => { writes++; return write.promise } }
    const first = runAdminSensitiveAction(lock, op)
    expect(await runAdminSensitiveAction(lock, op)).toBe('busy'); expect(confirms).toBe(1); expect(writes).toBe(0)
    decision.resolve(true); await Promise.resolve(); expect(writes).toBe(1)
    expect(await runAdminSensitiveAction(lock, op)).toBe('busy'); expect(writes).toBe(1)
    write.resolve(); expect(await first).toBe('executed'); expect(lock.current).toBe(false)
  })
  test('changed scope after confirmation or prior to opening never sends the old action', async () => {
    const lock = { current: false }; const decision = defer<boolean>(); let current = true; let writes = 0; let confirms = 0
    const op = { isCurrent: () => current, confirm: () => { confirms++; return decision.promise }, execute: async () => { writes++ } }
    const first = runAdminSensitiveAction(lock, op); current = false; decision.resolve(true)
    expect(await first).toBe('stale'); expect(writes).toBe(0); expect(lock.current).toBe(false)
    expect(await runAdminSensitiveAction(lock, op)).toBe('stale'); expect(confirms).toBe(1); expect(writes).toBe(0)
  })
  test('A → B → A cannot reuse the confirmation of the first displayed scope', async () => {
    const lock = { current: false }; const decision = defer<boolean>(); let currentScope = { target: 'A' }; const openingScope = currentScope; let writes = 0
    const pending = runAdminSensitiveAction(lock, { isCurrent: () => openingScope === currentScope, confirm: () => decision.promise, execute: async () => { writes++ } })
    currentScope = { target: 'B' }; currentScope = { target: 'A' }
    decision.resolve(true); expect(await pending).toBe('stale'); expect(writes).toBe(0)
  })
  test('request error releases lock without triggering any automatic retry', async () => {
    const lock = { current: false }; let writes = 0
    await expect(runAdminSensitiveAction(lock, { isCurrent: () => true, confirm: async () => true, execute: async () => { writes++; throw Error('synthetic failure') } })).rejects.toThrow('synthetic failure')
    expect(lock.current).toBe(false); expect(writes).toBe(1)
  })
  test('real AdminView binds every button and manual amount to the shared confirmation guard', () => {
    const view = readFileSync('src/components/aact/AdminView.tsx', 'utf8')
    expect(view).toContain("confirm: () => confirmAction(admissionDecisionDialog(app, status))")
    expect(view).toContain("confirmAction(agentDecisionDialog(app, status as 'APPROVED' | 'REJECTED'))")
    expect(view).toContain("confirm: () => confirmAction(agentDecisionDialog(a, 'ISSUE_CERTIFICATE'))")
    expect(view).toContain('const sensitiveActionLock = useRef(false)')
    expect(view.split('runAdminSensitiveAction(sensitiveActionLock,').length - 1).toBe(3)
    expect(view.split('scopeAtOpen === sensitiveScope.current').length - 1).toBe(3)
    expect(view).toContain("session?.role !== 'ADMIN' || session.id !== currentAdminId")
    expect(view).toContain('scope.admissionRevision === admissionQueryRevisionRef.current')
    expect(view).toContain('useAppStore.getState().view !== view')
    expect(view).toContain("if (entered === null) return")
    expect(view).toContain("if (!isCurrent()) { reportStaleDecision('stale'); return }\n        await applyAppStatus")
    expect(view).toContain('revocationAcknowledged !== true || revokeDialog?.app.id !== id')
    expect(view).toContain('تأكيد السحب وتعطيل الشهادات')
  })
})
