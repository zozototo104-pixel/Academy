import { createHash } from 'node:crypto'
import { db } from '@/lib/db'

export const TUITION_RECONCILIATION_ACTION = 'TUITION_PROVIDER_PAYMENT_RECONCILIATION_REQUIRED'
const receiptId = (provider: string, sessionId: string) => 'tuition-reconcile-' + createHash('sha256').update(provider + ':' + sessionId).digest('hex')

export async function priorTuitionProviderReceipt(input: { provider: 'STRIPE' | 'PAYPAL'; sessionId: string; invoiceNo: string; amountCents: number; currency: string }) {
  if (!input.sessionId) return null
  const row = await db.auditLog.findUnique({ where: { id: receiptId(input.provider, input.sessionId) } })
  if (!row) return null
  const evidence = parseTuitionProviderReceipt(row.details)
  const recorded = JSON.parse(row.details || '{}')
  if (row.action !== TUITION_RECONCILIATION_ACTION || row.entity !== 'Payment' || !evidence ||
      evidence.provider !== input.provider || evidence.sessionId !== input.sessionId ||
      recorded.invoiceNo !== input.invoiceNo || evidence.amountCents !== input.amountCents || evidence.currency !== input.currency) {
    throw new Error('RECONCILIATION_EVIDENCE_CONFLICT')
  }
  return evidence
}

// The provider has already confirmed receipt of funds. This is evidence,
// not a receipt or a successful tuition settlement. Persist once before
// acknowledging the webhook; never change any Payment or enrollment here.
export async function recordTuitionProviderReceipt(input: {
  paymentId: string; invoiceNo: string; provider: 'STRIPE' | 'PAYPAL'; sessionId: string;
  amountCents: number; currency: string; refusalCode: string;
}) {
  if (!input.sessionId || !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new Error('RECONCILIATION_EVIDENCE_INVALID')
  const id = receiptId(input.provider, input.sessionId)
  const details = JSON.stringify(input)
  // Unique deterministic ID tolerates Stripe's repeated delivery and the two
  // distinct paid event types for the same checkout session.
  const existing = await db.auditLog.upsert({
    where: { id },
    create: { id, actorName: input.provider, action: TUITION_RECONCILIATION_ACTION, entity: 'Payment', entityId: input.paymentId, details },
    update: {},
  }).catch(async error => {
    if (error?.code !== 'P2002') throw error
    const winner = await db.auditLog.findUnique({ where: { id } })
    if (!winner) throw error
    return winner
  })
  if (existing.action !== TUITION_RECONCILIATION_ACTION || existing.entityId !== input.paymentId || (() => { const original = parseTuitionProviderReceipt(existing.details); return !original || original.provider !== input.provider || original.sessionId !== input.sessionId || original.amountCents !== input.amountCents || original.currency !== input.currency || JSON.parse(existing.details || '{}').invoiceNo !== input.invoiceNo })()) {
    // Never silently associate one provider receipt with a different invoice
    // or modify the evidence already preserved.
    throw new Error('RECONCILIATION_EVIDENCE_CONFLICT')
  }
}

export function parseTuitionProviderReceipt(details: string | null) {
  try {
    const row = JSON.parse(details || '{}')
    if (!['STRIPE', 'PAYPAL'].includes(row.provider) || typeof row.sessionId !== 'string' || !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || typeof row.currency !== 'string') return null
    return { provider: row.provider as string, sessionId: row.sessionId as string, amountCents: row.amountCents as number, currency: row.currency as string, refusalCode: String(row.refusalCode || '') }
  } catch { return null }
}
