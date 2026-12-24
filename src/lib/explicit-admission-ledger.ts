import { TUITION_PAYMENT_SELECT } from './tuition-installments'

// seq2289/2292: the explicit admission ledger merges payments naming the
// admission with payments linked to the enrollment alone (the recovered
// waiting case), deduplicated by id. A payment naming a DIFFERENT
// admission is an identity conflict — never silently merged, never used
// to invent a link.
export type ExplicitLedgerRow = {
  id: string
  admissionId: string | null
  enrollmentId: string | null
  [key: string]: unknown
}

export class ExplicitLedgerIdentityError extends Error {
  readonly code = 'PAYMENT_IDENTITY_CONFLICT'
  constructor() {
    super('PAYMENT_IDENTITY_CONFLICT')
  }
}

export function mergeExplicitAdmissionPayments<T extends ExplicitLedgerRow>(
  rows: readonly T[],
  admissionId: string,
): T[] {
  if (rows.some((row) => row.admissionId && row.admissionId !== admissionId)) {
    throw new ExplicitLedgerIdentityError()
  }
  return [...new Map(rows.map((row) => [row.id, row])).values()]
}

export async function readExplicitAdmissionLedger(
  tx: any,
  input: { admissionId: string; enrollmentId?: string | null },
) {
  const rows = await tx.payment.findMany({
    where: {
      OR: [
        { admissionId: input.admissionId },
        ...(input.enrollmentId ? [{ enrollmentId: input.enrollmentId }] : []),
      ],
    },
    select: { ...TUITION_PAYMENT_SELECT, admissionId: true, enrollmentId: true },
  })
  return mergeExplicitAdmissionPayments(rows, input.admissionId)
}
