export interface ConfirmablePayment {
  id: string; invoiceNo: string; amount: number; amountCents?: number | null; status: string; purpose: string
  userId?: string | null; admissionId?: string | null; enrollmentId?: string | null; agentId?: string | null
  method?: string | null; provider?: string | null; payerName?: string | null
  admission?: { reference: string; fullName: string } | null
  agent?: { id: string; orgName: string; repName: string } | null
  tuitionOriginConflict?: boolean; tuitionReferenceOnly?: boolean; tuitionManualReconciliation?: boolean
  tuitionReconciliation?: readonly unknown[]
  proofs?: readonly { id: string; status: string; declaredAmount?: number | null; declaredAmountCents?: number | null }[]
  manualApprovalReference?: string | null; manualApprovalNote?: string | null
  cryptoTxHash?: string | null; cryptoVerificationStatus?: string | null; cryptoNetwork?: string | null; cryptoWalletAddress?: string | null
  waiverStatus?: string | null; waiverType?: string | null; waivedAmount?: number | null; waivedAmountCents?: number | null; originalAmount?: number | null; originalAmountCents?: number | null
  receiptNo?: string | null
}

export function paymentConfirmationOwner(payment: ConfirmablePayment) {
  return payment.admission?.fullName?.trim() || payment.agent?.orgName?.trim() || payment.payerName?.trim() || payment.agent?.repName?.trim() || ''
}

export function paymentConfirmationBlock(payment: ConfirmablePayment): string | null {
  if (payment.tuitionReferenceOnly || payment.tuitionOriginConflict || payment.tuitionManualReconciliation || payment.tuitionReconciliation?.length)
    return 'هذه الفاتورة مرجعية أو متعارضة أو تحتاج مصالحة، ولا يجوز تسويتها من التأكيد اليدوي.'
  if (payment.proofs?.some(proof => proof.status === 'PENDING')) return 'راجع إثبات الدفع المعلّق من أزرار الإثبات أولاً.'
  if (payment.status !== 'UNPAID') return 'الفاتورة لم تعد غير مسددة.'
  if (!payment.id || !payment.invoiceNo || !paymentConfirmationOwner(payment) || !Number.isFinite(payment.amount) || payment.amount < 0)
    return 'بيانات الفاتورة أو صاحبها غير مكتملة؛ راجع السجل قبل التأكيد.'
  return null
}

export function paymentConfirmationDescription(payment: ConfirmablePayment) {
  return `الفاتورة: ${payment.invoiceNo}\nصاحبها: ${paymentConfirmationOwner(payment)}\nالمبلغ الرسمي: ${payment.amount}$\n\nسيُطلب اعتماد وصول المبلغ، وإصدار الإيصال وتطبيق الأثر المرتبط بالسداد إذا استوفى شروط الخادم.`
}

// Only compare fields material to the decision. A refreshed row with different
// amount, evidence, ownership or collectible state must require a new approval.
export function paymentConfirmationFingerprint(p: ConfirmablePayment) {
  return JSON.stringify([p.id, p.invoiceNo, p.amount, p.amountCents ?? null, p.status, p.userId ?? null, p.admissionId ?? null, p.enrollmentId ?? null, p.agentId ?? null, p.purpose, p.method ?? null, p.provider ?? null,
    paymentConfirmationOwner(p), p.payerName ?? null, p.admission?.reference ?? null, p.admission?.fullName ?? null,
    p.agent?.id ?? null, p.agent?.orgName ?? null, p.agent?.repName ?? null,
    !!p.tuitionReferenceOnly, !!p.tuitionOriginConflict, !!p.tuitionManualReconciliation, p.tuitionReconciliation?.length ?? 0,
    (p.proofs || []).map(x => [x.id, x.status, x.declaredAmount ?? null, x.declaredAmountCents ?? null]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
    p.manualApprovalReference ?? null, p.manualApprovalNote ?? null, p.cryptoTxHash ?? null, p.cryptoVerificationStatus ?? null, p.cryptoNetwork ?? null, p.cryptoWalletAddress ?? null,
    p.waiverType ?? null, p.waiverStatus ?? null, p.waivedAmount ?? null, p.waivedAmountCents ?? null, p.originalAmount ?? null, p.originalAmountCents ?? null, p.receiptNo ?? null])
}

export function matchesPaymentConfirmation(original: ConfirmablePayment, fresh: ConfirmablePayment | undefined) {
  return !!fresh && !paymentConfirmationBlock(fresh) && paymentConfirmationFingerprint(original) === paymentConfirmationFingerprint(fresh)
}

// Unlike the general API helper, do not retry an uncertain monetary mutation.
// The existing server route and payload remain authoritative.
export async function submitAdminPaymentConfirmationOnce(fetcher: (url: string, init: RequestInit) => Promise<Response>, payload: { id: string; approvalReference: string; approvalNote: string }) {
  const response = await fetcher('/api/admin/payments', {
    method: 'PATCH', cache: 'no-store', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { status: response.status, code: data.code })
  if (data.ok !== true) throw new Error('لم يصل تأكيد واضح من الخادم؛ راجع حالة الفاتورة قبل إعادة المحاولة.')
  return data
}
