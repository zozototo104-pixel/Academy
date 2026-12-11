import type { Prisma, PrismaClient } from '@prisma/client'

// The exact lease from the claim is the fencing token. Re-check it while
// acquiring the row lock, before writing any bank items, trace or counters.
// The callback must contain database work only, never a provider request.
export function withQuestionBankJobLease<T>(
  client: Pick<PrismaClient, '$transaction'>,
  jobId: string,
  leaseUntil: Date,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T | null> {
  return client.$transaction(async (tx) => {
    const owned = await tx.questionBankGenerationJob.updateMany({
      where: { id: jobId, status: 'RUNNING', lockedUntil: { equals: leaseUntil, gt: new Date() } },
      data: { lockedUntil: leaseUntil },
    })
    if (owned.count !== 1) return null
    return write(tx)
  })
}
