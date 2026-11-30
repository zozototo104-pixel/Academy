import { describe, expect, test } from 'bun:test'
import { writePaymentProof } from '../../src/lib/payment-proof-write'

function world() {
  const rows: any[] = []
  const removed: string[] = []
  const pending: string[] = []
  const client = { paymentProof: {
    create: async ({ data }: any) => {
      if (rows.some((row) => row.paymentId === data.paymentId && row.checksum === data.checksum)) {
        throw Object.assign(new Error('duplicate'), { code: 'P2002' })
      }
      const row = { id: `proof-${rows.length + 1}`, ...data }
      rows.push(row)
      return row
    },
    findUnique: async ({ where }: any) => rows.find((row) =>
      row.paymentId === where.paymentId_checksum.paymentId && row.checksum === where.paymentId_checksum.checksum) ?? null,
    findFirst: async ({ where }: any) => rows.find((row) => row.storageKey === where.storageKey) ?? null,
  } }
  const cleanup = {
    remove: async (key: string) => { removed.push(key); return true },
    pending: async (key: string) => { pending.push(key) },
  }
  return { rows, removed, pending, client, cleanup }
}
const data = { paymentId: 'invoice-1', checksum: 'same-content', storageKey: 'payment-proofs/first.pdf' }

describe('proof write recovery', () => {
  test('concurrent identical uploads return one proof and delete only the losing upload', async () => {
    const w = world()
    const [a, b] = await Promise.all([
      writePaymentProof(w.client, data, w.cleanup),
      writePaymentProof(w.client, { ...data, storageKey: 'payment-proofs/second.pdf' }, w.cleanup),
    ])
    expect(a.proof.id).toBe(b.proof.id)
    expect(w.rows).toHaveLength(1)
    expect(w.removed).toEqual(['payment-proofs/second.pdf'])
    expect(w.pending).toEqual([])
  })
  test('a rejected insert removes its unreferenced file and remains an error', async () => {
    const w = world()
    w.client.paymentProof.create = async () => { throw new Error('write failed') }
    await expect(writePaymentProof(w.client, data, w.cleanup)).rejects.toThrow('write failed')
    expect(w.removed).toEqual([data.storageKey])
  })
  test('lost response after commit recovers the record and preserves its file', async () => {
    const w = world()
    const create = w.client.paymentProof.create
    w.client.paymentProof.create = async (args) => { await create(args); throw new Error('response lost') }
    const result = await writePaymentProof(w.client, data, w.cleanup)
    expect(result.proof.id).toBe('proof-1')
    expect(w.removed).toEqual([])
  })
  test('an unreadable database preserves the upload and records a cleanup marker', async () => {
    const w = world()
    w.client.paymentProof.create = async () => { throw new Error('database unavailable') }
    w.client.paymentProof.findUnique = async () => { throw new Error('database unavailable') }
    await expect(writePaymentProof(w.client, data, w.cleanup)).rejects.toThrow('database unavailable')
    expect(w.removed).toEqual([])
    expect(w.pending).toEqual([data.storageKey])
  })
  test('a failed storage deletion is recorded without hiding the winning proof', async () => {
    const w = world()
    await writePaymentProof(w.client, data, w.cleanup)
    w.cleanup.remove = async () => false
    const result = await writePaymentProof(w.client, { ...data, storageKey: 'payment-proofs/other.pdf' }, w.cleanup)
    expect(result.proof.id).toBe('proof-1')
    expect(w.pending).toEqual(['payment-proofs/other.pdf'])
  })
})
