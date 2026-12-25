import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusAdmissionIdWhere,campusEnrollmentIdWhere,campusBoundPaymentOwnerWhere,campusPaymentLinksAllow} from '@/lib/campus-record-scope'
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
  invoiceNo: string; programId: string | null; programTitle: string | null; purpose: string
  paymentStatus: string; proofStatus: 'PENDING' | 'ACCEPTED' | 'REJECTED' | null
  amountCents: number | null; currency: string | null; refundStatus: string | null
}>
type FinanceRead =
  | { status: 'ok'; scope: 'program' | 'account'; invoices: FinanceFact[]; truncated: boolean }
  | { status: 'not_accessible' } | { status: 'unavailable' }

/** Official student ledger projection. The caller masks values locally before
 * any external model use. No proof contents, payout details or payable action.
 */
export async function readCampusFinanceFacts(programId?: string, boundScope?:CampusBoundScope): Promise<FinanceRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&!boundScope.admissionIds.length&&!boundScope.enrollmentIds.length)return {status:'not_accessible'}
    const admission = {...studentAdmissionOwnershipWhere(user),...campusAdmissionIdWhere(boundScope)}
    const ownEnrollment = { userId: user.id,...campusEnrollmentIdWhere(boundScope) }
    if (programId) {
      const [application, enrollment] = await Promise.all([
        db.admissionApplication.findFirst({ where: { ...admission, programId }, select: { id: true } }),
        db.enrollment.findFirst({ where: { ...ownEnrollment, programId }, select: { id: true } }),
      ])
      if (!application && !enrollment) return { status: 'not_accessible' }
    }

    const where: Prisma.PaymentWhereInput = {
      AND: boundScope ? campusBoundPaymentOwnerWhere(boundScope,user,programId).AND : [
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
          invoiceNo: true, purpose: true, status: true, amount: true, amountCents: true, currency: true, admissionId: true, enrollmentId: true,
          admission: { select: { programId: true, program: true, programRef: { select: { titleAr: true } } } },
          enrollment: { select: { programId: true, admissionId: true, program: { select: { titleAr: true } } } },
          proofs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { status: true } },
          waiverCodes: { where: { status: { in: ['ISSUED','VERIFIED'] } }, take: 1, select: { status: true } },
          waiverStatus: true,
          refundClaim: { select: { refundRequest: { select: { status: true } } } },
        },
      })
    }
    const [current, history] = await Promise.all([load(['UNPAID','PENDING'], MAX_CURRENT), load(['PAID','WAIVED'], MAX_HISTORY)])
    const distinctBills = [...new Map([...current.slice(0, MAX_CURRENT), ...history.slice(0, MAX_HISTORY)].filter(invoice=>campusPaymentLinksAllow(boundScope,invoice))
      .map(row => [row.invoiceNo, row])).values()]
    const admissions = [...new Set(distinctBills.flatMap(invoice => {
      const admId = invoice.admissionId || invoice.enrollment?.admissionId
      return invoice.purpose === 'TUITION' && ['UNPAID','PENDING'].includes(invoice.status) && admId ? [admId] : []
    }))]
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
      const programTitle =
        invoice.enrollment?.program?.titleAr?.trim() ||
        invoice.admission?.programRef?.titleAr?.trim() ||
        invoice.admission?.program?.trim() ||
        null
      return [{
        invoiceNo: invoice.invoiceNo, purpose: invoice.purpose, programId: admissionProgram ?? enrollmentProgram ?? null,
        programTitle,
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
