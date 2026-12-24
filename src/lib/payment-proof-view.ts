// Both payment queries return the newest proof first. Only the invoice can confirm settlement.
type Invoice = { status: string; method?: string | null; proofs?: { status: string }[] }

export function paymentProofView(invoice: Invoice) {
  // UNPAID is the current open-invoice state; PENDING is the older open
  // state still shown on the student's dashboard while settlement/proof
  // review is unresolved. Neither state confirms payment by itself.
  if (invoice.status !== 'UNPAID' && invoice.status !== 'PENDING') return
  switch (invoice.proofs?.[0]?.status) {
    case 'PENDING':
      return { status: 'PENDING', label: 'إثبات الدفع قيد مراجعة الإدارة', detail: 'لم يتأكد السداد بعد. لا تكرر التحويل لهذه الفاتورة.' }
    case 'REJECTED':
      return { status: 'REJECTED', label: 'إثبات الدفع مرفوض', detail: 'راجع سبب الرفض في الفاتورة وارفع إثباتًا مصحّحًا.' }
    case 'ACCEPTED':
      return { status: 'ACCEPTED', label: 'قُبل الإثبات', detail: 'لم يتأكد سداد الفاتورة بعد. راجع الإدارة قبل أي تحويل آخر.' }
  }
}

type ListedInvoice = {
  purpose: string; status: string; admissionId?: string | null; enrollment?: { admissionId?: string | null } | null; waiverStatus?: string | null; waiverCodes?: { status: string }[]
}

// An approved installment replaces the original UNPAID full tuition invoice,
// except while an official waiver workflow still needs that invoice. A
// PENDING invoice is already in an unresolved settlement/proof workflow and
// remains visible on the dashboard, so it is not silently superseded here.
export function visibleOnStudentInvoiceList(invoice: ListedInvoice, approvedInstallments: ReadonlySet<string>) {
  const activeWaiver = invoice.waiverStatus === 'REQUESTED' || invoice.waiverStatus === 'VERIFIED' ||
    invoice.waiverCodes?.some(code => code.status === 'ISSUED' || code.status === 'VERIFIED')
  const linkedAdmissionId = invoice.admissionId || invoice.enrollment?.admissionId
  return Boolean(activeWaiver || !(invoice.purpose === 'TUITION' && invoice.status === 'UNPAID' &&
    linkedAdmissionId && approvedInstallments.has(linkedAdmissionId)))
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
