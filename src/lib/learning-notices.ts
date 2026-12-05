import type { Prisma } from '@prisma/client'
import { isAactTestEmail } from './prod-safety'

// In-app coordination notices only, saved atomically with each transition.
// Never call a real email or WhatsApp transport from planning operations.
export async function notifyLearningStaff(tx: Prisma.TransactionClient, supervisorId: string, title: string, body: string) {
  const targets = await tx.user.findMany({
    where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { id: supervisorId, role: 'SUPERVISOR' }] },
    select: { id: true, role: true, email: true },
  })
  const data = targets.filter(u => !isAactTestEmail(u.email)).map(u => ({
    userId: u.id, type: 'GENERAL', title, body, link: u.role === 'ADMIN' ? '/?view=admin&tab=learning-plans' : 'supervisor',
  }))
  if (data.length) await tx.notification.createMany({ data })
}
