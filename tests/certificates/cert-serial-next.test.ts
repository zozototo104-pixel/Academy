/// <reference types="bun-types" />
import { nextCertificateSerial } from '@/lib/certificate-identity'
import { describe, expect, test } from 'bun:test'
import { nextCertSerialFromExisting } from '@/lib/cert-serial'

// Guard: الرقم التسلسلي التالي = أكبر رقم موجود + 1، لا عدد الشهادات + 1.
// بعد حذف شهادة أو وجود فجوة كان العدد + 1 يعيد رقمًا موجودًا فيفشل
// الإصدار بـ Unique constraint failed on serial.
describe('nextCertSerialFromExisting', () => {
  test('فجوة/حذف: لا يعيد رقمًا موجودًا', () => {
    // شهادتان فقط لكن أكبر رقم 3 (حُذفت 2): العدد + 1 = 3 وهو موجود.
    expect(nextCertSerialFromExisting(['AACT-C-2026-00001', 'AACT-C-2026-00003'], 2026))
      .toBe('AACT-C-2026-00004')
  })

  test('بلا شهادات يبدأ من 1', () => {
    expect(nextCertSerialFromExisting([], 2026)).toBe('AACT-C-2026-00001')
  })

  test('يتجاهل سنوات أخرى وصيغًا غير مطابقة', () => {
    expect(nextCertSerialFromExisting(
      ['AACT-C-2025-00999', 'LEG-0042', 'AACT-C-2026-XYZ', 'AACT-C-2026-00007'],
      2026,
    )).toBe('AACT-C-2026-00008')
  })

  test('يتجاوز 99999 دون قص', () => {
    expect(nextCertSerialFromExisting(['AACT-C-2026-99999'], 2026)).toBe('AACT-C-2026-100000')
  })
})


test('database allocations preserve bigint digits without rounding', async () => {
  const value = BigInt('9007199254740993')
  const tx = { $queryRaw: async () => [{ value }] } as unknown as Parameters<typeof nextCertificateSerial>[0]
  expect(await nextCertificateSerial(tx)).toMatch(/^AACT-C-\d{4}-9007199254740993$/)
  expect(nextCertSerialFromExisting(['AACT-C-2026-9007199254740993'], 2026)).toBe('AACT-C-2026-9007199254740994')
})

test('unavailable sequence fails closed instead of issuing an invented serial', async () => {
  const tx = { $queryRaw: async () => [] } as unknown as Parameters<typeof nextCertificateSerial>[0]
  await expect(nextCertificateSerial(tx)).rejects.toThrow('CERTIFICATE_SERIAL_SEQUENCE_UNAVAILABLE')
})
