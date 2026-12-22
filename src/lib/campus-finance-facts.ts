import type { Prisma } from '@prisma/client'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { excludeTrainerPayments } from '@/lib/trainer-portal-scope'
import { paymentProofView, visibleOnStudentInvoiceList } from '@/lib/payment-proof-view'
import { readActiveTuitionInstallmentAppeal } from '@/lib/tuition-installments'

const MAX_CURRENT = 20
const MAX_HISTORY = 20
type FinanceFact = Readonly<{
  invoiceNo: string; programId: string | null; purpose: string
  paymentStatus: string; proofStatus: 'PENDING' | 'ACCEPTED' | 'REJECTED' | null
  amountCents: number | null; currency: string | null; refundStatus: string | null
}>
type FinanceRead =
  | { status: 'ok'; scope: 'program' | 'account'; invoices: FinanceFact[]; truncated: boolean }
  | { status: 'not_accessible' } | { status: 'unavailable' }

/** Official student ledger projection. The caller masks values locally before
 * any external model use. No proof contents, payout details or payable action.
 */
export async function readCampusFinanceFacts(programId?: string): Promise<FinanceRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    const admission = studentAdmissionOwnershipWhere(user)
    const ownEnrollment = { userId: user.id }
    if (programId) {
      const [application, enrollment] = await Promise.all([
        db.admissionApplication.findFirst({ where: { ...admission, programId }, select: { id: true } }),
        db.enrollment.findFirst({ where: { ...ownEnrollment, programId }, select: { id: true } }),
      ])
      if (!application && !enrollment) return { status: 'not_accessible' }
    }

    const where: Prisma.PaymentWhereInput = {
      AND: [
        studentPaymentOwnershipWhere(user), excludeTrainerPayments,
        { OR: [{ userId: null }, { userId: user.id }] },
        { OR: [{ admissionId: null }, { admission: { is: { ...admission, ...(programId ? { programId } : {}) } } }] },
        { OR: [{ enrollmentId: null }, { enrollment: { is: { ...ownEnrollment, ...(programId ? { programId } : {}) } } }] },
        ...(programId ? [{ OR: [{ admissionId: { not: null } }, { enrollmentId: { not: null } }] }] : []),
      ],
    }
    function load(status: string[], limit: number) {
      return db.payment.findMany({
        where: { ...where, status: { in: status } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: {
          invoiceNo: true, purpose: true, status: true, amount: true, amountCents: true, currency: true, admissionId: true,
          admission: { select: { programId: true } }, enrollment: { select: { programId: true } },
          proofs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { status: true } },
          waiverCodes: { where: { status: { in: ['ISSUED','VERIFIED'] } }, take: 1, select: { status: true } },
          waiverStatus: true,
          refundClaim: { select: { refundRequest: { select: { status: true } } } },
        },
      })
    }
    const [current, history] = await Promise.all([load(['UNPAID','PENDING'], MAX_CURRENT), load(['PAID','WAIVED'], MAX_HISTORY)])
    const distinctBills = [...new Map([...current.slice(0, MAX_CURRENT), ...history.slice(0, MAX_HISTORY)]
      .map(row => [row.invoiceNo, row])).values()]
    const admissions = [...new Set(distinctBills.flatMap(invoice =>
      invoice.purpose === 'TUITION' && ['UNPAID','PENDING'].includes(invoice.status) && invoice.admissionId ? [invoice.admissionId] : []))]
    const approved = new Set<string>()
    for (const id of admissions) {
      if ((await readActiveTuitionInstallmentAppeal(id,{ requireVerifiedRead: true }))?.status === 'APPROVED') approved.add(id)
    }
    const invoices = distinctBills.flatMap((invoice): FinanceFact[] => {
      const admissionProgram = invoice.admission?.programId
      const enrollmentProgram = invoice.enrollment?.programId
      if (admissionProgram && enrollmentProgram && admissionProgram !== enrollmentProgram) return []
      if (!visibleOnStudentInvoiceList(invoice, approved)) return []
      const amount = invoice.amountCents ?? Math.round(invoice.amount * 100)
      const proof = paymentProofView(invoice)?.status
      return [{
        invoiceNo: invoice.invoiceNo, purpose: invoice.purpose, programId: admissionProgram ?? enrollmentProgram ?? null,
        paymentStatus: invoice.status,
        proofStatus: proof === 'PENDING' || proof === 'ACCEPTED' || proof === 'REJECTED' ? proof : null,
        amountCents: Number.isSafeInteger(amount) && amount >= 0 ? amount : null,
        currency: /^[A-Z]{3}$/.test(invoice.currency) ? invoice.currency : null,
        refundStatus: invoice.refundClaim?.refundRequest.status ?? null,
      }]
    })
    return { status: 'ok', scope: programId ? 'program' : 'account', invoices,
      truncated: current.length > MAX_CURRENT || history.length > MAX_HISTORY }
  } catch {
    return { status: 'unavailable' }
  }
}
