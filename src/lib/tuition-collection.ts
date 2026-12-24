import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { paymentAmountDollars } from '@/lib/money'
import { inferTotalTuition, tuitionPaidTotal, roundMoney } from '@/lib/tuition-ledger'
import { withoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'
import { TUITION_RECONCILIATION_ACTION } from '@/lib/tuition-reconciliation'
import { readExplicitAdmissionLedger, resolveCollectionAdmissionId, TuitionCollectionOriginConflict, TUITION_ORIGIN_CONFLICT, TUITION_ORIGIN_ERROR } from '@/lib/tuition-admission-ledger'

type CollectionClient = Pick<Prisma.TransactionClient, 'payment' | 'tuitionInstallmentAppeal' | 'learningCohortRefundPaymentClaim' | 'admissionApplication' | 'auditLog' | 'enrollment'>
type CollectionPayment = { id: string; admissionId?: string | null; enrollmentId?: string | null; userId?: string | null; purpose: string; status: string }

export const TUITION_REFERENCE_ONLY = 'TUITION_REFERENCE_ONLY'
export const TUITION_REFERENCE_ERROR = 'فاتورة أصل الرسوم مرجعية لخطة التقسيط وليست قابلة للتحصيل. استخدم فاتورة القسط الحالية أو أنشئ دفعة من الرصيد المتبقي. إذا سبق إرسال مبلغ فعلي فراجع الإدارة قبل أي دفع آخر.'
const installmentStatuses = ['UNPAID', 'PAID', 'WAIVED']

// Scope is the exact admission, never the student's name or other programmes.
export async function tuitionReferenceOnly(payment: CollectionPayment, client: CollectionClient = db): Promise<boolean> {
  if (payment.purpose !== 'TUITION' || payment.status !== 'UNPAID') return false
  const admissionId = await resolveCollectionAdmissionId(client, payment)
  if (!admissionId) return false
  const [appeal, ledger] = await Promise.all([
    client.tuitionInstallmentAppeal.findFirst({ where: { admissionId, status: 'APPROVED' }, select: { id: true } }),
    readExplicitAdmissionLedger(client, admissionId),
  ])
  if (!ledger) throw new TuitionCollectionOriginConflict()
  return !!appeal || ledger.payments.some(row => row.purpose === 'TUITION_INSTALLMENT' && installmentStatuses.includes(row.status))
}

// Same ledger projection as tuition plans, including actually paid refunds.
export async function readTuitionCollectionBalance(admissionId: string, client: CollectionClient = db) {
  const ledger = await readExplicitAdmissionLedger(client, admissionId)
  if (!ledger) return null
  const { app, payments } = ledger
  const available = await withoutPaidRefundClaims(client, payments)
  const total = inferTotalTuition(payments, Number(app.programRef?.price || 0))
  const covered = app.scholarshipFull ? total : tuitionPaidTotal(available)
  return { total, paid: covered, remaining: roundMoney(Math.max(0, total - covered)) }
}

// Used by the paginated admin ledger; references are retained in the list,
// but excluded from collectible-invoice and manual-confirmation totals.
export async function tuitionReferenceAdmissionIds(client: CollectionClient = db): Promise<string[]> {
  const [appeals, installments] = await Promise.all([
    client.tuitionInstallmentAppeal.findMany({ where: { status: 'APPROVED' }, select: { admissionId: true }, distinct: ['admissionId'] }),
    client.payment.findMany({ where: { OR: [{ admissionId: { not: null } }, { enrollment: { is: { admissionId: { not: null } } } }], purpose: 'TUITION_INSTALLMENT', status: { in: installmentStatuses } }, select: { admissionId: true, enrollment: { select: { admissionId: true } } }, distinct: ['admissionId', 'enrollmentId'] }),
  ])
  return [...new Set([...appeals.flatMap(row => row.admissionId ? [row.admissionId] : []), ...installments.flatMap(row => [row.admissionId, row.enrollment?.admissionId].filter((id): id is string => !!id))])]
}

export const TUITION_INSTALLMENT_BALANCE_CHANGED = 'TUITION_INSTALLMENT_BALANCE_CHANGED'
export async function tuitionCollectionRefusal(
  payment: CollectionPayment & { amount: number; amountCents?: number | null },
  client: CollectionClient = db,
): Promise<{ code: string; error: string } | null> {
  if (payment.status !== 'UNPAID' || !['TUITION', 'TUITION_INSTALLMENT'].includes(payment.purpose)) return null
  try {
    const admissionId = await resolveCollectionAdmissionId(client, payment)
    if (!admissionId) return null
    const reconciliation = await client.auditLog.findFirst({ where: { action: TUITION_RECONCILIATION_ACTION, entity: 'Payment', entityId: payment.id }, select: { id: true } })
    if (reconciliation) return { code: 'TUITION_RECONCILIATION_REQUIRED', error: 'يوجد قبض موثق لدى المزود لهذه الفاتورة يحتاج مصالحة إدارية. لا تدفع أو تؤكد مرة أخرى.' }
    if (await tuitionReferenceOnly(payment, client)) return { code: TUITION_REFERENCE_ONLY, error: TUITION_REFERENCE_ERROR }
    if (payment.purpose !== 'TUITION_INSTALLMENT') return null
    const balance = await readTuitionCollectionBalance(admissionId, client)
    const amount = paymentAmountDollars(payment)
    if (!balance || roundMoney(amount) > balance.remaining) return {
      code: TUITION_INSTALLMENT_BALANCE_CHANGED,
      error: 'مبلغ القسط يتجاوز الرصيد المتبقي الآن. راجع الإدارة قبل أي دفع أو تأكيد.',
    }
    return null
  } catch (error) {
    if (error instanceof TuitionCollectionOriginConflict) return { code: TUITION_ORIGIN_CONFLICT, error: TUITION_ORIGIN_ERROR }
    throw error
  }
}
