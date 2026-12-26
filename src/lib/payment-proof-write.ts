// Internal queue keys use the existing durable Setting store and stay out of the settings API.
export const PROOF_INTENT_PREFIX = 'payment-proof-upload:'

/** Persist a newly stored proof, recovering races and ambiguous DB responses.
 * Storage keys are unique per upload; never delete a key until a fresh read
 * proves that no proof references it. A DB outage leaves a recovery marker. */
export async function writePaymentProof(
  client: any,
  data: { paymentId: string; checksum: string; storageKey: string; [key: string]: unknown },
  cleanup: {
    remove: (key: string) => Promise<boolean>
    pending: (key: string) => Promise<void>
  },
  persist?: () => Promise<any>,
): Promise<{ proof: any; duplicate: boolean }> {
  try {
    return { proof: await (persist ? persist() : client.paymentProof.create({ data })), duplicate: false }
  } catch (writeError) {
    let existing: any
    try {
      existing = await client.paymentProof.findUnique({
        where: { paymentId_checksum: { paymentId: data.paymentId, checksum: data.checksum } },
      })
      const referenced = existing?.storageKey === data.storageKey || await client.paymentProof.findFirst({
        where: { storageKey: data.storageKey }, select: { id: true },
      })
      if (!referenced && !(await cleanup.remove(data.storageKey))) {
        await cleanup.pending(data.storageKey)
      }
    } catch {
      // The insert may have committed before its response was lost. Preserve
      // the bytes if reference verification or storage deletion is unavailable.
      await cleanup.pending(data.storageKey).catch(() => {})
      throw writeError
    }
    if (existing) return { proof: existing, duplicate: true }
    throw writeError
  }
}

/** Upload handlers have a 60-second lifetime. Only reconcile intents idle for
 * a full day, and verify the reference before deleting the private object. */
export async function reconcileProofUploads(client: any, remove: (key: string) => Promise<boolean>, now = new Date()) {
  const rows = await client.setting.findMany({
    where: { key: { startsWith: PROOF_INTENT_PREFIX }, updatedAt: { lt: new Date(now.getTime() - 86_400_000) } },
    orderBy: [{ updatedAt: 'asc' }, { key: 'asc' }], select: { key: true }, take: 100,
  })
  let failed = 0
  for (const { key } of rows) {
    const storageKey = key.slice(PROOF_INTENT_PREFIX.length)
    try {
      if (!storageKey.startsWith('payment-proofs/')) throw new Error('Unexpected proof upload key')
      const linked = await client.paymentProof.findFirst({ where: { storageKey }, select: { id: true } })
      if (!linked && !await remove(storageKey)) throw new Error('Storage deletion not confirmed')
      await client.setting.deleteMany({ where: { key } })
    } catch (error) {
      failed++
      console.error('Payment proof reconciliation deferred', error)
      await client.setting.updateMany({ where: { key }, data: { updatedAt: now } })
    }
  }
  return { checked: rows.length, failed }
}
