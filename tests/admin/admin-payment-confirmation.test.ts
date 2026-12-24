import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { matchesPaymentConfirmation, paymentConfirmationBlock, paymentConfirmationDescription, paymentConfirmationFingerprint, submitAdminPaymentConfirmationOnce, type ConfirmablePayment } from '../../src/lib/admin-payment-confirmation'
import { runAdminSensitiveAction } from '../../src/lib/admin-sensitive-actions'
const base: ConfirmablePayment = { id: 'qa-pay-1', invoiceNo: 'QA-001', amount: 80, status: 'UNPAID', purpose: 'TUITION_INSTALLMENT', method: 'DIRECT_PAYMENT', payerName: 'اسم اصطناعي', admission: { fullName: 'طالب اختبار', reference: 'QA-ADM' }, proofs: [], manualApprovalReference: 'ABC123', manualApprovalNote: 'synthetic evidence' }
const defer = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }

describe('manual payment confirmation is explicit, current and non-retrying', () => {
  test('identifies official invoice, owner, amount and effect using existing record', () => {
    const text = paymentConfirmationDescription(base)
    for (const value of ['QA-001', 'طالب اختبار', '80$', 'إصدار الإيصال']) expect(text).toContain(value)
    expect(paymentConfirmationDescription({ ...base, admission: null, agent: { id: 'qa-agent', orgName: 'جهة اختبار', repName: 'ممثل' } })).toContain('جهة اختبار')
    expect(paymentConfirmationDescription({ ...base, admission: null })).toContain('اسم اصطناعي')
  })
  test('all reference, conflict, reconciliation, pending proof and non-unpaid controls block approval', () => {
    const invalid: Partial<ConfirmablePayment>[] = [
      { tuitionReferenceOnly: true }, { tuitionOriginConflict: true }, { tuitionManualReconciliation: true }, { tuitionReconciliation: [{ sample: true }] },
      { proofs: [{ id: 'qa-proof', status: 'PENDING' }] }, { status: 'PAID' }, { status: 'WAIVED' }, { invoiceNo: '' }, { amount: NaN }, { amount: -1 },
      { payerName: null, admission: null, agent: null },
    ]
    expect(paymentConfirmationBlock(base)).toBeNull()
    for (const attrs of invalid) { const row = { ...base, ...attrs }; expect(paymentConfirmationBlock(row)).not.toBeNull(); expect(matchesPaymentConfirmation(base, row)).toBe(false) }
  })
  test('fresh exact row must retain amount, owner, status, evidence, crypto, waiver, and identity', () => {
    expect(matchesPaymentConfirmation(base, { ...base })).toBe(true)
    expect(matchesPaymentConfirmation(base, undefined)).toBe(false)
    for (const attrs of [
      { amount: 81 }, { amountCents: 8001 }, { userId: 'other-user' }, { enrollmentId: 'other-enrollment' }, { id: 'other-payment' }, { invoiceNo: 'QA-001-x' }, { payerName: 'another' }, { admission: { reference: 'OTHER', fullName: 'طالب اختبار' } },
      { proof: undefined, proofs: [{ id: 'new', status: 'ACCEPTED' }] }, { manualApprovalReference: 'updated' }, { manualApprovalNote: 'updated note' },
      { cryptoVerificationStatus: 'VERIFIED', cryptoTxHash: 'changed' }, { method: 'USDT' }, { waiverStatus: 'APPROVED', waivedAmount: 5 }, { receiptNo: 'new' },
    ]) expect(matchesPaymentConfirmation(base, { ...base, ...attrs })).toBe(false)
    expect(paymentConfirmationFingerprint({ ...base, proofs: [{ id: 'b', status: 'REJECTED' }, { id: 'a', status: 'ACCEPTED' }] })).toBe(paymentConfirmationFingerprint({ ...base, proofs: [{ id: 'a', status: 'ACCEPTED' }, { id: 'b', status: 'REJECTED' }] }))
  })
  test('cancel, repeated click, changed scope and changed server row send zero PATCHes', async () => {
    const lock = { current: false }; let sends = 0; let dialogs = 0; let current = true; let fresh = { ...base }; const decision = defer<boolean>()
    const op = { isCurrent: () => current, confirm: () => { dialogs++; return decision.promise }, execute: async () => { if (current && matchesPaymentConfirmation(base, fresh)) sends++ } }
    const pending = runAdminSensitiveAction(lock, op)
    expect(await runAdminSensitiveAction(lock, op)).toBe('busy'); expect(dialogs).toBe(1); expect(sends).toBe(0)
    decision.resolve(false); expect(await pending).toBe('cancelled'); expect(sends).toBe(0)
    current = false; expect(await runAdminSensitiveAction(lock, op)).toBe('stale'); expect(sends).toBe(0)
    current = true; fresh = { ...base, proofs: [{ id: 'new', status: 'PENDING' }] }
    await runAdminSensitiveAction(lock, { ...op, confirm: async () => true }); expect(sends).toBe(0)
    fresh = { ...base }; await runAdminSensitiveAction(lock, { ...op, confirm: async () => true }); expect(sends).toBe(1)
  })
  test('one request with existing server body, no implicit retry after uncertain network error or malformed success', async () => {
    const calls: any[] = []
    const payload = { id: base.id, approvalReference: 'ABC', approvalNote: 'synthetic note' }
    const success = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ ok: true, receiptNo: 'SYNTHETIC' }), { status: 200 }) })
    const result = await submitAdminPaymentConfirmationOnce(success, payload)
    expect(result.ok).toBe(true); expect(calls).toHaveLength(1); expect(calls[0].url).toBe('/api/admin/payments'); expect(calls[0].init.method).toBe('PATCH'); expect(JSON.parse(calls[0].init.body)).toEqual(payload)
    const failure = (async () => { calls.push('failure'); throw Error('synthetic lost response') })
    await expect(submitAdminPaymentConfirmationOnce(failure, payload)).rejects.toThrow('synthetic lost response'); expect(calls).toHaveLength(2)
    const invalid = (async () => { calls.push('invalid'); return new Response('{}', { status: 200 }) })
    await expect(submitAdminPaymentConfirmationOnce(invalid, payload)).rejects.toThrow('لم يصل تأكيد'); expect(calls).toHaveLength(3)
  })
  test('real AdminExtras uses one dialog branch, fresh exact read, one guarded PATCH, and preserves proof review', () => {
    const source = readFileSync('src/components/aact/AdminExtras.tsx', 'utf8')
    const body = source.slice(source.indexOf('  const confirm = async (payment: PaymentRow)'), source.indexOf('  const reviewPaymentProof = async'))
    expect(body).toContain('paymentConfirmationBlock(payment)')
    expect(body).toContain('runAdminSensitiveAction(paymentConfirmLock')
    expect(body).toContain("if (method !== 'USDT' && !evidenceSufficient)")
    expect(body).toContain('if (value === null) return false')
    expect(body).toContain('approvalReference = trimmed'); expect(body).toContain('approvalNote = trimmed')
    expect(body).toContain('return true\n          }\n          return confirmAction(')
    expect(body).toContain('scope === scopeAtOpen'); expect(body).toContain('scope.revision === paymentQueryRevisionRef.current')
    expect(body).toContain('row.id === payment.id && row.invoiceNo === payment.invoiceNo')
    expect(body).toContain('if (!isCurrent() || !matchesPaymentConfirmation(payment, exact)) { stale(); load(); return }')
    expect(body).toContain('نتيجة السداد غير مؤكدة')
    expect(body).toContain('لم يُرسل تأكيد السداد')
    expect(body.split('submitAdminPaymentConfirmationOnce(fetch,').length - 1).toBe(1)
    expect(body.indexOf('const fresh = await api')).toBeLessThan(body.indexOf('submitAdminPaymentConfirmationOnce(fetch,'))
    expect(source).toContain('disabled={p.tuitionOriginConflict || p.tuitionReferenceOnly || !!p.tuitionReconciliation?.length || proofReviewBusy === proof.id}')
    expect(source).toContain("title: 'تأكيد قبول دفع ناقص'")
  })
})
