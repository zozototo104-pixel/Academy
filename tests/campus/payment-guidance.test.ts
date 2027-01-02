import { expect, test } from 'bun:test'
import { paymentInstructions } from '../../src/lib/campus-procedures'

const method = (id: string, enabled = true, configured = true) => ({ id, enabled, configured })

test('campus finance does not advertise dormant or unverified payment options', () => {
  expect(paymentInstructions([
    ...['STRIPE', 'PAYPAL', 'BANK_TRANSFER', 'FAWRY', 'PAYMOB'].map(id => method(id)),
    method('DIRECT_PAYMENT', false),
    method('USDT', true, false),
  ])).toEqual([])
})

test('campus finance uses the actual direct payment and USDT invoice paths', () => {
  const instructions = paymentInstructions([
    method('STRIPE'), method('DIRECT_PAYMENT'), method('USDT'), method('PAYPAL'),
  ])
  expect(instructions).toHaveLength(2)
  expect(instructions[0]).toContain('اتفق مع الإدارة')
  expect(instructions[1]).toContain('نافذة الفاتورة')
  expect(instructions[1]).toContain('رقم العملية')
})
