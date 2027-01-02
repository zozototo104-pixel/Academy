import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { paymentAmountCents } from '@/lib/money'
import { tuitionCollectionRefusal } from '@/lib/tuition-collection'

// بوابة «هل تقبل هذه الفاتورة مالاً أصلاً؟» قبل إنشاء جلسة دفع أو قبول
// إثبات. التسوية نفسها مشروطة بـUNPAID (markInvoicePaid)، فترك بوابة
// تأخذ مال فاتورة WAIVED أو بحالة غير معروفة كان يعني مالاً مقبوضاً
// وتسوية فاشلة. وفواتير تجديد باحث أُلغي اعتماده أو حُذف ملفه لا تُمدّد
// شيئاً عند التسوية (applyResearcherRenewalTx يحجبها)، فتُرفض هنا قبل
// الدفع لا بعده. الملكية تبقى مسؤولية كل مسار قبل نداء هذه البوابة،
// وفحص المدرب الأخص (trainer-checkout) يبقى كما هو في موضعه.

export type PayablePayment = {
  id: string
  status: string
  purpose: string
  userId: string | null
  admissionId?: string | null
  enrollmentId?: string | null
  amount: number
  amountCents: number | null
}

export type PayabilityRefusal = { status: number; error: string }

/** يعيد سبب الرفض، أو null إذا كانت الفاتورة قابلة للسداد الآن. */
export async function paymentPayabilityRefusal(
  payment: PayablePayment,
  context: 'checkout' | 'proof',
  client: Prisma.TransactionClient = db,
): Promise<PayabilityRefusal | null> {
  if (payment.status === 'PAID') {
    return {
      status: 400,
      error: context === 'proof'
        ? 'الفاتورة مسددة بالفعل ولا تحتاج إثبات دفع جديد'
        : 'الفاتورة مسددة بالفعل',
    }
  }
  if (payment.status === 'WAIVED') {
    return {
      status: 400,
      error: context === 'proof'
        ? 'الفاتورة معفاة ولا تحتاج إثبات دفع'
        : 'الفاتورة معفاة ولا يوجد مبلغ مستحق عليها',
    }
  }
  if (payment.status !== 'UNPAID') {
    return { status: 409, error: 'هذه الفاتورة غير مفتوحة للسداد. راجع الإدارة قبل أي دفع.' }
  }
  let amountCents = 0
  try {
    amountCents = paymentAmountCents(payment)
  } catch {
    amountCents = 0
  }
  if (amountCents <= 0) {
    return { status: 400, error: 'لا يوجد مبلغ مستحق للسداد على هذه الفاتورة' }
  }

  const tuitionRefusal = await tuitionCollectionRefusal(payment, client)
  if (tuitionRefusal) return { status: 409, error: tuitionRefusal.error }

  if (payment.purpose === 'RESEARCHER_RENEWAL') {
    const profile = payment.userId
      ? await client.academicResearcherProfile.findUnique({
          where: { userId: payment.userId },
          select: { status: true, admissionId: true, revokedAt: true, deletedAt: true },
        })
      : null
    if (!profile || (payment.admissionId && payment.admissionId !== profile.admissionId)) {
      return { status: 409, error: 'فاتورة التجديد غير مرتبطة بملف باحث قابل للتجديد. راجع الإدارة قبل أي دفع.' }
    }
    // نفس تعريف الملغى/المحذوف في effectiveResearcherStatus: الحالة أو
    // ختمها الزمني. المنتهي (EXPIRED) يجدد طبيعياً فلا يُحجب هنا.
    if (profile.status === 'DELETED' || profile.deletedAt) {
      return { status: 409, error: 'حُذف ملف الباحث المرتبط بفاتورة التجديد، فلا يمكن سدادها. راجع الإدارة.' }
    }
    if (profile.status === 'REVOKED' || profile.revokedAt) {
      return { status: 409, error: 'أُلغي اعتماد الباحث المرتبط بفاتورة التجديد، فلا يمكن سدادها. راجع الإدارة.' }
    }
  }
  return null
}
