import type { Payment, Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { paymentAmountCents } from '@/lib/money'
import { TRAINER_APPLICATION, TRAINER_FEE_PURPOSES, trainerPaymentWhere } from '@/lib/trainer-portal-scope'

export const checkoutAgentSelect = { kind: true, accreditationType: true, status: true, revokedAt: true } as const

type Invoice = Pick<Payment, 'id' | 'agentId' | 'purpose' | 'status' | 'userId' | 'amount' | 'amountCents'> & {
  agent: Prisma.AgentApplicationGetPayload<{ select: typeof checkoutAgentSelect }> | null
}

// A historical invoice may be unlinked. Only the portal's verified owner
// predicate can authorize it. Never fall through to generic email matching.
export async function checkTrainerCheckout(
  payment: Invoice, user: Parameters<typeof trainerPaymentWhere>[0], privileged: boolean,
  client: Pick<Prisma.TransactionClient, 'payment'> = db,
) {
  const agent = payment.agent
  if (agent?.kind !== TRAINER_APPLICATION.kind || agent.accreditationType !== TRAINER_APPLICATION.accreditationType ||
      !TRAINER_FEE_PURPOSES.some(purpose => purpose === payment.purpose)) return null

  const scope: Prisma.PaymentWhereInput = privileged ? {} : trainerPaymentWhere(user, payment.agentId || undefined)
  if (!payment.agentId || (!privileged && !await client.payment.findFirst({
    where: { id: payment.id, AND: [scope] }, select: { id: true },
  }))) {
    return { ok: false, status: 403, error: 'هذه الفاتورة غير مرتبطة بحسابك' } as const
  }
  const openStates = ['PENDING', 'APPROVED']
  if (agent.revokedAt || !openStates.includes(agent.status)) {
    return { ok: false, status: 409, error: 'أُغلق طلب اعتماد المدرّب ولا يمكن بدء الدفع' } as const
  }
  if (payment.status !== 'UNPAID' || payment.amount <= 0 || paymentAmountCents(payment) <= 0) {
    return { ok: false, status: 400, error: 'لا يوجد مبلغ مستحق للسداد على هذه الفاتورة' } as const
  }

  // Recheck ownership, amount and lifecycle on the write, including when
  // the application is closed while payment settings are being loaded.
  const where: Prisma.PaymentWhereUniqueInput = {
    id: payment.id, status: 'UNPAID', purpose: payment.purpose, userId: payment.userId,
    amount: payment.amount, amountCents: payment.amountCents, agentId: payment.agentId,
    agent: { is: { ...TRAINER_APPLICATION, status: { in: openStates }, revokedAt: null } },
    AND: [scope],
  }
  return { ok: true, where } as const
}
