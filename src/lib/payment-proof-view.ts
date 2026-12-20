// Both payment queries return the newest proof first. Only the invoice can confirm settlement.
type Invoice = { status: string; method?: string | null; proofs?: { status: string }[] }

export function paymentProofView(invoice: Invoice) {
  if (invoice.status !== 'UNPAID') return
  switch (invoice.proofs?.[0]?.status) {
    case 'PENDING':
      return { status: 'PENDING', label: 'إثبات الدفع قيد مراجعة الإدارة', detail: 'لم يتأكد السداد بعد. لا تكرر التحويل لهذه الفاتورة.' }
    case 'REJECTED':
      return { status: 'REJECTED', label: 'إثبات الدفع مرفوض', detail: 'راجع سبب الرفض في الفاتورة وارفع إثباتًا مصحّحًا.' }
    case 'ACCEPTED':
      return { status: 'ACCEPTED', label: 'قُبل الإثبات', detail: 'لم يتأكد سداد الفاتورة بعد. راجع الإدارة قبل أي تحويل آخر.' }
  }
}

export function invoiceDestination(invoice: Invoice, waiver: boolean, counter: boolean) {
  if (invoice.status !== 'UNPAID') return 'invoice'
  if (waiver) return 'waiver'
  if (paymentProofView(invoice) || (counter && ['DIRECT_PAYMENT','USDT','BANK_TRANSFER','CASH'].includes(invoice.method || ''))) return 'proof'
  return 'checkout'
}

export function campusPaymentMethods<T extends { id: string }>(methods?: T[]) {
  return (methods || []).filter(m => m.id === 'DIRECT_PAYMENT' || m.id === 'USDT')
}
