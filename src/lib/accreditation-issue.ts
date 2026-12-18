import { db } from '@/lib/db'
import { nextCertSerial } from '@/lib/settings'
import { accreditationHolderName, accreditationCategoryInvoiceSettled, hasRevokedAccreditationCertificate } from '@/lib/accreditation-certificate'
import { randomBytes } from 'node:crypto'

const ACC_LABEL: Record<string, string> = {
  COMPANY: 'اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)',
  CONSULTANT: 'اعتماد مستشار دولي',
  TRAINER: 'اعتماد مدرب دولي معتمد',
  QUALITY: 'اعتماد الجودة',
}

export type ManualAccreditationIssueResult =
  | { ok: true; certificate: any }
  | { ok: false; error: string; status: number }

// إصدار يدوي لشهادة اعتماد لطلب معتمد بلا شهادة صالحة. الحارس:
// طلب اعتماد معتمد + فاتورة رسوم فئة مسوّاة فعلاً (مسددة أو معفاة
// بصفر) + لا شهادة اعتماد صالحة قائمة. بلا فاتورة أصلاً لا إصدار:
// صفر الإعدادات تسعير يدوي مش مجاني، فلا شهادة بلا إثبات دفع/إعفاء.
// القفل على صف الطلب يمنع الإصدار المكرر المتزامن.
export async function issueAccreditationCertificateManually(
  agentId: string,
  issuer: { id: string; name: string },
): Promise<ManualAccreditationIssueResult> {
  return db.$transaction(async (tx: any): Promise<ManualAccreditationIssueResult> => {
    await tx.$queryRaw`SELECT id FROM "AgentApplication" WHERE id = ${agentId} FOR UPDATE`
    const agent = await tx.agentApplication.findUnique({
      where: { id: agentId },
      include: { certificates: true },
    })
    if (!agent) return { ok: false, error: 'طلب الاعتماد غير موجود', status: 404 }
    if (agent.kind !== 'ACCREDITATION' || agent.status !== 'APPROVED' || agent.revokedAt) {
      return { ok: false, error: 'الإصدار اليدوي لطلبات الاعتماد المعتمدة فقط', status: 409 }
    }
    if ((agent.certificates || []).some((c: any) => c.type === 'ACCREDITATION' && c.valid && !c.revokedAt)) {
      return { ok: false, error: 'توجد شهادة اعتماد صالحة لهذا الطلب أصلاً', status: 409 }
    }
    if (hasRevokedAccreditationCertificate(agent.certificates)) {
      // إلغاء الشهادة فردياً يترك الطلب معتمداً وفاتورته مسوّاة،
      // فكان الإصدار اليدوي يبعث اعتماداً مسحوباً بشهادة جديدة.
      return { ok: false, error: 'شهادة اعتماد هذا الطلب ملغاة — لا تُبعث بالإصدار اليدوي، وإعادة الاعتماد تحتاج قراراً مستقلاً أو طلباً جديداً', status: 409 }
    }
    const categoryPayments = await tx.payment.findMany({
      where: { agentId, purpose: 'ACCREDITATION' },
      select: { status: true, amount: true, amountCents: true },
    })
    const settled = categoryPayments.some((pay: any) => accreditationCategoryInvoiceSettled(pay))
    if (!settled) {
      return {
        ok: false,
        error: categoryPayments.length
          ? 'رسوم فئة الاعتماد غير مسوّاة بعد — لا إصدار قبل السداد أو الإعفاء'
          : 'لا إصدار بلا فاتورة رسوم فئة مسوّاة — أصدر الفاتورة/التسعير أولاً ثم سوِّها بالسداد أو الإعفاء',
        status: 409,
      }
    }
    const serial = await nextCertSerial(tx)
    const certificate = await tx.certificate.create({
      data: {
        serial,
        qrToken: randomBytes(16).toString('hex'),
        type: 'ACCREDITATION',
        holderName: accreditationHolderName(agent),
        program: ACC_LABEL[agent.accreditationType || ''] || 'اعتماد دولي',
        country: agent.country,
        agentId: agent.id,
      },
    })
    // Issuance and the authenticated issuer's audit must commit together.
    await tx.auditLog.create({
      data: {
        actorId: issuer.id,
        actorName: issuer.name,
        action: 'ISSUE_ACCREDITATION_CERTIFICATE_MANUAL',
        entity: 'Certificate',
        entityId: certificate.id,
        details: `${certificate.serial} — ${certificate.holderName} (${certificate.program}) — agent=${agentId}`,
      },
    })
    return { ok: true, certificate }
  })
}
