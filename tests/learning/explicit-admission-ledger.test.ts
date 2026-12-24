import { expect, mock, test } from 'bun:test'

mock.module('@/lib/db', () => ({ db: {} }))
const { mergeExplicitAdmissionPayments, readExplicitAdmissionLedger, ExplicitLedgerIdentityError } =
  await import('../../src/lib/explicit-admission-ledger')

const row = (id: string, admissionId: string | null, enrollmentId: string | null) =>
  ({ id, admissionId, enrollmentId, purpose: 'TUITION', status: 'PAID', amount: 100 })

test('new admission: admission payments only, deduplicated', () => {
  const merged = mergeExplicitAdmissionPayments(
    [row('p1', 'adm1', null), row('p1', 'adm1', null), row('p2', 'adm1', 'enr1')], 'adm1')
  expect(merged.map((r) => r.id)).toEqual(['p1', 'p2'])
})

test('recovered waiting: enrollment-linked payment with no admission merges', () => {
  const merged = mergeExplicitAdmissionPayments(
    [row('fee', 'adm1', null), row('linked', null, 'enr1')], 'adm1')
  expect(merged.map((r) => r.id)).toEqual(['fee', 'linked'])
})

test('different identity: payment naming another admission is refused', () => {
  expect(() => mergeExplicitAdmissionPayments(
    [row('fee', 'adm1', null), row('foreign', 'adm2', 'enr1')], 'adm1'))
    .toThrow(ExplicitLedgerIdentityError)
})

test('readExplicitAdmissionLedger queries admission OR enrollment under caller tx', async () => {
  let seenWhere: any = null
  const tx = { payment: { findMany: async ({ where }: any) => {
    seenWhere = where
    return [row('fee', 'adm1', null), row('linked', null, 'enr1')]
  } } }
  const merged = await readExplicitAdmissionLedger(tx, { admissionId: 'adm1', enrollmentId: 'enr1' })
  expect(seenWhere).toEqual({ OR: [{ admissionId: 'adm1' }, { enrollmentId: 'enr1' }] })
  expect(merged.map((r: any) => r.id)).toEqual(['fee', 'linked'])
})
