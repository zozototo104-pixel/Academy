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
): Promise<{ proof: any; duplicate: boolean }> {
  try {
    return { proof: await client.paymentProof.create({ data }), duplicate: false }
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
