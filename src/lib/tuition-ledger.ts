import { paymentAmountDollars } from '@/lib/money'

export const TUITION_PURPOSES = ['TUITION', 'TUITION_INSTALLMENT']

export type TuitionPayment = { id?: string; purpose: string; status: string; amount: number; amountCents?: number | null; waiverType?: string | null; waiverStatus?: string | null; waivedAmount?: number | null; waivedAmountCents?: number | null; originalAmount?: number | null; originalAmountCents?: number | null }

export const TUITION_PAYMENT_SELECT = {
  id: true,
  purpose: true,
  status: true,
  amount: true,
  amountCents: true,
  waiverType: true,
  waiverStatus: true,
  waivedAmount: true,
  waivedAmountCents: true,
  originalAmount: true,
  originalAmountCents: true,
} as const

function amountOf(payment: TuitionPayment): number {
  return paymentAmountDollars(payment)
}

function originalAmountOf(payment: TuitionPayment): number {
  const originalCents = Number(payment.originalAmountCents || 0)
  if (originalCents > 0) return roundMoney(originalCents / 100)
  const original = Number(payment.originalAmount || 0)
  if (original > 0) return roundMoney(original)
  return roundMoney(amountOf(payment) + waivedAmountOf(payment))
}

function waivedAmountOf(payment: TuitionPayment): number {
  const waivedCents = Number(payment.waivedAmountCents || 0)
  if (waivedCents > 0) return roundMoney(waivedCents / 100)
  return roundMoney(Number(payment.waivedAmount || 0))
}

export function isTuitionPayment(payment: TuitionPayment): boolean {
  return TUITION_PURPOSES.includes(payment.purpose)
}

// A status label alone is not official academic fee/tuition waiver evidence.
// PROGRAM_APPLIED is the recorded, approved application-fee waiver path.
// Other service invoices retain their existing settlement contract.
export function admissionPaymentSettled(payment: Pick<TuitionPayment, 'purpose' | 'status' | 'waiverType' | 'waiverStatus'>): boolean {
  if (payment.status === 'PAID') return true
  if (payment.status !== 'WAIVED') return false
  if (payment.purpose === 'APPLICATION_FEE') return ['APPROVED', 'PROGRAM_APPLIED'].includes(String(payment.waiverStatus)) &&
    ['APPLICATION_FEE', 'PARTIAL_TUITION', 'FULL_SCHOLARSHIP'].includes(String(payment.waiverType))
  if (TUITION_PURPOSES.includes(payment.purpose)) return payment.waiverStatus === 'APPROVED' &&
    ['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'].includes(String(payment.waiverType))
  return true
}


function actualPaidAmountOf(payment: TuitionPayment): number {
  return payment.status === 'PAID' ? amountOf(payment) : 0
}

function approvedWaiverCreditOf(payment: TuitionPayment): number {
  if (payment.waiverStatus !== 'APPROVED') return 0
  if (!['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'].includes(String(payment.waiverType || ''))) return 0
  const waived = waivedAmountOf(payment)
  if (waived > 0) return waived
  return payment.status === 'WAIVED' ? originalAmountOf(payment) : 0
}

function settledAmountOf(payment: TuitionPayment): number {
  return roundMoney(actualPaidAmountOf(payment) + approvedWaiverCreditOf(payment))
}

export function roundMoney(n: number): number {
  return Math.max(0, Math.round((Number(n) || 0) * 100) / 100)
}

export function tuitionPaidTotal(payments: TuitionPayment[]): number {
  return roundMoney(payments.filter(isTuitionPayment).reduce((sum, payment) => sum + settledAmountOf(payment), 0))
}

export function inferTotalTuition(payments: TuitionPayment[], fallback = 0): number {
  const fallbackTuition = Number(fallback) || 0
  const fullTuition = payments.filter((p) => p.purpose === 'TUITION').map(originalAmountOf)
  const maxFull = Math.max(0, ...fullTuition)

  // لا نجمع فاتورة الرسوم الكاملة مع فواتير التقسيط، لأن التقسيط يمثل
  // دفعات على نفس الرسوم وليس رسوماً إضافية. إذا توفر سعر البرنامج أو
  // فاتورة TUITION كاملة فهما مصدر إجمالي الرسوم. نستخدم مجموع التقسيط
  // فقط كخطة احتياطية للبيانات القديمة التي لا تحتوي فاتورة TUITION/سعر برنامج.
  if (fallbackTuition > 0 || maxFull > 0) {
    return roundMoney(Math.max(fallbackTuition, maxFull))
  }

  const installmentsOnly = payments
    .filter((p) => p.purpose === 'TUITION_INSTALLMENT')
    .reduce((sum, p) => sum + originalAmountOf(p), 0)
  return roundMoney(installmentsOnly)
}
