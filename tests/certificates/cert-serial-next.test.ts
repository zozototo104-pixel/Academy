/// <reference types="bun-types" />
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
