import { expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.RESEARCH_TEST_DB
const isolated = url && url === process.env.DATABASE_URL &&
  new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci'
const pgTest = isolated ? test : test.skip

pgTest('trainer invoices enforce portal ownership and open status through checkout and concurrent changes', async () => {
  const db = new PrismaClient()
  const prefix = crypto.randomUUID()
  const account = (name: string) => db.user.create({ data: {
    name, email: name + prefix + '@example.test', password: 'test-only', emailVerifiedAt: new Date(),
  } })
  const owner = await account('owner')
  const other = await account('other')
  let actor = owner
  let gatewayCalls = 0
  let beforeCheckout = async () => {}
  mock.module('@/lib/db', () => ({ db }))
  mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor, requireUser: async () => actor }))
  mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {} }))
  mock.module('@/lib/supervisor-scope', () => ({ isAssignedStudent: async () => false }))
  mock.module('@/lib/tuition-installments', () => ({ getAdmissionTuitionPlan: async () => null }))
  mock.module('@/lib/settle-payment', () => ({ markInvoicePaid: () => { throw new Error('Unexpected settlement') } }))
  mock.module('@/lib/payments', () => ({
    isProductionRuntime: () => false, sandboxPaymentsAllowed: () => true, sandboxPaymentsBlockedMessage: () => '',
    getGatewayConfig: async () => { await beforeCheckout(); return { usdtWalletAddress: 'test' } },
    paymentMethodStatus: () => ({ enabled: true }),
    createProviderCheckout: async () => { gatewayCalls++; return { ok: true, provider: 'SANDBOX' } },
  }))
  mock.module('@/lib/storage', () => ({
    getStorageDownloadPathForKey: () => null, storeFileBuffer: () => { throw new Error('Unexpected upload') },
    deleteStoredFile: async () => {}, storageErrorMessage: () => '',
  }))

  const agent = await db.agentApplication.create({ data: {
    userId: owner.id, email: owner.email, kind: 'ACCREDITATION', accreditationType: 'TRAINER',
    status: 'APPROVED', repName: 'Test', orgName: 'Test', phone: '000', country: 'PS',
  } })
  try {
    const payments = await import('../../src/app/api/payments/route')
    const checkout = await import('../../src/app/api/payments/checkout/route')
    const proofs = await import('../../src/app/api/payments/proofs/route')
    const create = (suffix: string, userId: string | null = owner.id, purpose = 'ACCREDITATION') =>
      db.payment.create({ data: {
        invoiceNo: prefix + suffix, userId, payerEmail: owner.email, purpose, amount: 100, amountCents: 10000,
        agentId: purpose === 'TUITION' ? null : agent.id, description: 'test',
      } })
    const request = (invoiceNo: string, method = 'DIRECT_PAYMENT') => new NextRequest('http://localhost/api/payments/checkout', {
      method: 'POST', body: JSON.stringify({ invoiceNo, method }),
    })
    const post = (invoiceNo: string, method?: string) => checkout.POST(request(invoiceNo, method))
    const proof = (paymentId: string) => {
      const form = new FormData()
      form.set('paymentId', paymentId)
      form.set('amount', '100')
      form.set('file', new File(['test'], 'test.txt', { type: 'text/plain' }))
      return proofs.POST(new NextRequest('http://localhost/proofs', { method: 'POST', body: form }))
    }
    const setStatus = (status: string) => db.agentApplication.update({ where: { id: agent.id }, data: { status } })
    const read = (id: string) => db.payment.findUniqueOrThrow({ where: { id } })
    const legacy = await create('legacy', null)
    const tuition = await create('tuition', owner.id, 'TUITION')
    const view = await payments.GET(new NextRequest('http://localhost/api/payments?scope=trainer&request=' + agent.id))
    expect((await view.json()).payments.map((p: { id: string }) => p.id)).toEqual([legacy.id])
    actor = other
    expect((await post(legacy.invoiceNo)).status).toBe(403)
    actor = { ...owner, emailVerifiedAt: null }
    expect((await post(legacy.invoiceNo)).status).toBe(403)
    expect((await read(legacy.id)).userId).toBeNull()
    actor = owner
    expect((await post(legacy.invoiceNo)).status).toBe(200)
    expect(await read(legacy.id)).toMatchObject({ userId: owner.id, method: 'DIRECT_PAYMENT', status: 'UNPAID' })

    const conflict = await create('conflict', other.id)
    await payments.GET(new NextRequest('http://localhost/api/payments'))
    expect((await read(conflict.id)).userId).toBe(other.id)
    expect((await post(conflict.invoiceNo)).status).toBe(403)
    actor = other
    expect((await post(conflict.invoiceNo)).status).toBe(403)
    actor = owner
    const regular = await create('regular')
    expect((await post(regular.invoiceNo)).status).toBe(200)
    actor = other
    expect((await proof(regular.id)).status).toBe(404)
    expect((await proof(tuition.id)).status).toBe(404)
    actor = owner
    const blocked = await create('blocked')
    for (const status of ['REJECTED', 'REVOKED']) {
      await setStatus(status)
      for (const method of ['DIRECT_PAYMENT', 'USDT', 'STRIPE']) {
        expect((await post(blocked.invoiceNo, method)).status).toBe(409)
      }
      expect((await payments.POST(request(blocked.invoiceNo))).status).toBe(409)
      expect((await proof(regular.id)).status).toBe(409)
    }
    expect((await post(tuition.invoiceNo)).status).toBe(200)
    await setStatus('APPROVED')
    for (const status of ['PAID', 'WAIVED', 'UNPAID']) {
      const amount = status === 'PAID' ? 100 : 0
      await db.payment.update({ where: { id: blocked.id }, data: { status, amount, amountCents: amount * 100 } })
      expect((await post(blocked.invoiceNo)).status).toBe(400)
      expect((await post(blocked.invoiceNo, 'STRIPE')).status).toBe(400)
    }
    expect(await read(blocked.id)).toMatchObject({ method: null, providerRef: null })

    const race = await create('race')
    beforeCheckout = async () => { await setStatus('REVOKED') }
    for (const method of ['DIRECT_PAYMENT', 'STRIPE']) {
      await setStatus('APPROVED')
      expect((await post(race.invoiceNo, method)).status).toBe(409)
    }
    expect(await read(race.id)).toMatchObject({ method: null, providerRef: null })
    expect(gatewayCalls).toBe(0)
    beforeCheckout = async () => {}
    await db.agentApplication.update({ where: { id: agent.id }, data: { status: 'PENDING', userId: null, email: owner.email.toUpperCase() } })
    const fee = await create('fee', null, 'ACCREDITATION_FEE')
    expect((await post(fee.invoiceNo, 'STRIPE')).status).toBe(200)
    expect(gatewayCalls).toBe(1)
    expect(await read(fee.id)).toMatchObject({ userId: owner.id, provider: 'SANDBOX' })
  } finally {
    await db.payment.deleteMany({ where: { invoiceNo: { startsWith: prefix } } })
    await db.agentApplication.delete({ where: { id: agent.id } })
    await db.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } })
    await db.$disconnect()
  }
})
