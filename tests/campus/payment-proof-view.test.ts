import { expect, test } from 'bun:test'
import { campusPaymentMethods, invoiceDestination, paymentProofView } from '../../src/lib/payment-proof-view'

const bill = { status: 'UNPAID', method: 'DIRECT_PAYMENT' }
test('counter opens the existing proof form, preserves waiver intent and never starts a settled payment', () => {
  expect(invoiceDestination({status:'UNPAID'},false,true)).toBe('checkout')
  expect(invoiceDestination(bill,false,false)).toBe('checkout')
  for(const method of ['DIRECT_PAYMENT','USDT']) {
    expect(invoiceDestination({...bill,method},false,true)).toBe('proof')
    expect(invoiceDestination({...bill,method},true,true)).toBe('waiver')
  }
  for(const status of ['PAID','WAIVED']) {
    const target = {...bill,status,proofs:[{status:'PENDING'}]}
    expect(invoiceDestination(target,true,true)).toBe('invoice')
    expect(paymentProofView(target)).toBeUndefined()
  }
})

test('only the newest proof controls review guidance and no proof implies confirmed settlement', () => {
  for(const status of ['PENDING','REJECTED','ACCEPTED']) {
    const target={...bill, proofs:[{status},{status:'PENDING'}]}
    expect(invoiceDestination(target,false,true)).toBe('proof')
    expect(paymentProofView(target)?.status).toBe(status)
    expect(paymentProofView(target)?.label).not.toContain('مسددة')
  }
  expect(paymentProofView({...bill, proofs:[{status:'REJECTED'}]})?.label).toContain('مرفوض')
})

test('campus counter never exposes configured gateways or simulated payments', () => {
  const ids=['STRIPE','DIRECT_PAYMENT','PAYPAL','USDT','SANDBOX']
  expect(campusPaymentMethods(ids.map(id=>({id,configured:true}))).map(m=>m.id)).toEqual(['DIRECT_PAYMENT','USDT'])
  expect(campusPaymentMethods()).toEqual([])
})
