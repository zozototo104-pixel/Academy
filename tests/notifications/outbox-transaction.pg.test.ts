import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { CronScanBusyError, runCursorScan } from '../../src/lib/cron-scan'
import { runCronStage } from '../../src/lib/cron-stage'

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) throw new Error('A dedicated local academy_audit database is required')
}
const pgTest = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
mock.module('@/lib/db', () => ({ db }))
let providerSubmissions = 0
let fixtureWaitlistRecipient: string | null = null
let fixtureWaitlistSubmissions = 0
let fixtureAdmin: { id: string; name: string; role: string } | null = null
mock.module('@/lib/mailer', () => ({
  sendEmailDetailed: async (input: { to?: string }) => {
    providerSubmissions++
    if (fixtureWaitlistRecipient && input.to === fixtureWaitlistRecipient) {
      fixtureWaitlistSubmissions++
      return 'SENT' as const
    }
    throw new Error('No real delivery in integration tests')
  },
  emailTemplate: () => '',
}))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => {
    if (!fixtureAdmin) throw new Error('UNAUTHORIZED')
    return fixtureAdmin
  },
}))
mock.module('@/lib/whatsapp-cloud', () => ({
  sendOfficialWhatsAppTemplate: async () => { providerSubmissions++; throw new Error('No real WhatsApp delivery in integration tests') },
}))
const { enqueueOutbox, dispatchOutboxBatch } = await import('../../src/lib/outbox')
const event = { key: 'audit-pg:duplicate', kind: 'GENERAL', title: 'اختبار', body: 'اختبار' }
afterAll(async () => {
  if (url) {
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'audit-pg:' } } })
    await db.setting.deleteMany({ where: { key: { in: [
      'AUDIT_PG_AFTER_ENQUEUE', 'CRON_SCAN:audit-pg', 'CRON_STATUS:audit-pg:stage-overlap',
      'CRON_STATUS:audit-pg:late-success', 'CRON_STATUS:audit-pg:late-failure',
    ] } } })
  }
  await db.$disconnect()
})

pgTest('a duplicate enqueue does not abort the surrounding PostgreSQL transaction', async () => {
  const first = await enqueueOutbox(db, event)
  const second = await db.$transaction(async (tx) => {
    const result = await enqueueOutbox(tx, event)
    await tx.setting.upsert({ where: { key: 'AUDIT_PG_AFTER_ENQUEUE' }, create: { key: 'AUDIT_PG_AFTER_ENQUEUE', value: 'committed' }, update: { value: 'committed' } })
    return result
  })
  expect(second.id).toBe(first.id)
  expect((await db.setting.findUnique({ where: { key: 'AUDIT_PG_AFTER_ENQUEUE' } }))?.value).toBe('committed')
})

pgTest('an enclosing failure rolls back the outbox event with its business transaction', async () => {
  await expect(db.$transaction(async (tx) => {
    await enqueueOutbox(tx, { ...event, key: 'audit-pg:rollback' })
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'audit-pg:rollback' } })).toBe(0)
})

pgTest('database leases serialize two simultaneous scans and persist their next position', async () => {
  const processed: string[] = []
  const rows = ['1', '2', '3'].map((id) => ({ id }))
  let signalStarted!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { signalStarted = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  const input = {
    key: 'audit-pg', batchSize: 2, limit: 2,
    load: async (after: string | null, take: number) => rows.filter((row) => !after || row.id > after).slice(0, take),
    process: async (row: { id: string }) => {
      processed.push(row.id)
      if (row.id === '1') { signalStarted(); await held }
    },
  }
  const first = runCursorScan(db, input)
  await started
  const concurrent = await runCursorScan(db, input).catch((error) => error)
  release()
  await first
  expect(concurrent).toBeInstanceOf(CronScanBusyError)
  expect(concurrent.progress.busy).toBe(true)
  await runCursorScan(db, input)
  expect(processed).toEqual(['1', '2', '3'])
})

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

pgTest('a busy PostgreSQL stage cannot publish health while its owner fails', async () => {
  const name = 'audit-pg:stage-overlap'
  const key = `CRON_STATUS:${name}`
  const lastSuccessAt = '2026-01-01T00:00:00.000Z'
  const initial = JSON.stringify({ ok: true, errors: 0, lastSuccessAt, lastRunAt: lastSuccessAt })
  await db.setting.upsert({ where: { key }, create: { key, value: initial }, update: { value: initial } })
  const started = deferred()
  const held = deferred()
  const owner = runCronStage(db, name, async () => {
    started.release()
    await held.promise
    throw new Error('synthetic stage failure')
  })
  try {
    await started.promise
    const before = (await db.setting.findUniqueOrThrow({ where: { key } })).value
    let duplicateWork = false
    const busy = await runCronStage(db, name, async () => { duplicateWork = true; return 0 })
    expect(busy).toMatchObject({ ok: false, busy: true, errors: 0, lastSuccessAt })
    expect(duplicateWork).toBe(false)
    expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe(before)
  } finally {
    held.release()
    await owner
  }
  expect(JSON.parse((await db.setting.findUniqueOrThrow({ where: { key } })).value))
    .toMatchObject({ ok: false, errors: 1, lastSuccessAt, lease: null, leaseUntil: 0 })
})

for (const oldFails of [false, true]) {
  pgTest(`PostgreSQL fences late ${oldFails ? 'failure' : 'success'} after stage lease takeover`, async () => {
    const name = `audit-pg:${oldFails ? 'late-failure' : 'late-success'}`
    const key = `CRON_STATUS:${name}`
    await db.setting.deleteMany({ where: { key } })
    const started = deferred()
    const held = deferred()
    const old = runCronStage(db, name, async () => {
      started.release()
      await held.promise
      if (oldFails) throw new Error('old owner failed')
      return 'old success'
    })
    let newestRaw = ''
    try {
      await started.promise
      const state = JSON.parse((await db.setting.findUniqueOrThrow({ where: { key } })).value)
      // Only this synthetic fixture lease is expired; no real clock or rows change.
      await db.setting.update({ where: { key }, data: { value: JSON.stringify({ ...state, leaseUntil: 0 }) } })
      const successor = await runCronStage(db, name, async () => {
        if (!oldFails) throw new Error('new owner failed')
        return 'new success'
      })
      expect(successor.ok).toBe(oldFails)
      newestRaw = (await db.setting.findUniqueOrThrow({ where: { key } })).value
    } finally {
      held.release()
      await old
    }
    expect((await old).busy).toBe(true)
    expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe(newestRaw)
  })
}

pgTest('a committed intent survives an interrupted local upload and reclaims its private file', async () => {
  const parsed = new URL(url!)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) throw Error('Dedicated local database required')
  const { storeFileBuffer, deleteStoredFile } = await import('../../src/lib/storage')
  const { reconcileProofUploads, PROOF_INTENT_PREFIX } = await import('../../src/lib/payment-proof-write')
  let storageKey = ''
  try {
    const object = await storeFileBuffer({
      namespace: 'payment-proofs/' + randomUUID(), fileName: 'fixture.txt',
      mimeType: 'text/plain', buffer: Buffer.from('fixture'),
      beforeWrite: async key => {
        storageKey = key
        await db.setting.create({ data: { key: PROOF_INTENT_PREFIX + storageKey, value: '' } })
        await expect(fs.stat(path.join('.data/private-uploads', storageKey))).rejects.toThrow()
      },
    })
    expect(object.provider).toBe('local')
    const file = path.join('.data/private-uploads', storageKey)
    expect(await fs.readFile(file, 'utf8')).toBe('fixture')
    const sweep = () => reconcileProofUploads(db, key => deleteStoredFile(key, true))
    expect((await sweep()).checked).toBe(0)
    await db.setting.update({ where: { key: PROOF_INTENT_PREFIX + storageKey }, data: { updatedAt: new Date(0) } })
    expect(await sweep()).toEqual({ checked: 1, failed: 0 })
    await expect(fs.stat(file)).rejects.toThrow()
    expect(await db.setting.count({ where: { key: PROOF_INTENT_PREFIX + storageKey } })).toBe(0)
  } finally {
    if (storageKey) {
      await deleteStoredFile(storageKey, true)
      await db.setting.deleteMany({ where: { key: PROOF_INTENT_PREFIX + storageKey } })
    }
  }
})

pgTest('real PostgreSQL serializes invitation receipt and recovery races without another provider submission', async () => {
  const prefix = 'audit-invite-' + randomUUID()
  const adminId = prefix + '-admin'
  const programId = prefix + '-program'
  const examId = prefix + '-exam'
  const candidateId = prefix + '-candidate'
  const emailInviteId = prefix + '-email'
  const ambiguousInviteId = prefix + '-ambiguous'
  const waInviteId = prefix + '-wa'
  const ids = [emailInviteId, ambiguousInviteId, waInviteId]
  const waKey = 'COMPREHENSIVE_INVITE_WHATSAPP_V1:' + waInviteId
  const emailKey = 'COMPREHENSIVE_INVITE_EMAIL_V1:' + emailInviteId
  const countBefore = providerSubmissions
  const { POST } = await import('../../src/app/api/admin/comprehensive-exams/[id]/candidates/[candidateId]/invitations/[invitationId]/route')
  const { applyComprehensiveInviteWhatsAppReceipt } = await import('../../src/lib/comprehensive-exam-phase2')
  try {
    await db.user.create({ data: { id: adminId, email: prefix + '@aact.test', name: 'Synthetic admin', role: 'ADMIN', password: 'not-a-login' } })
    fixtureAdmin = { id: adminId, name: 'Synthetic admin', role: 'ADMIN' }
    await db.program.create({ data: { id: programId, slug: programId, titleAr: 'اختبار معزول', description: 'Synthetic only', category: 'SERVICE' } })
    await db.comprehensiveExam.create({ data: { id: examId, programId, level: 'DOCTORATE', title: 'Synthetic exam', status: 'READY' } })
    await db.comprehensiveExamCandidate.create({ data: {
      id: candidateId, examId, fullName: 'Synthetic candidate', nationalId: prefix,
      email: prefix + '@aact.test', phone: '+12025550100', status: 'APPROVED', submittedBy: 'ADMIN',
      externalCertificateFileKey: 'fixture-only', externalCertificateFileName: 'fixture.pdf',
      idDocumentFileKey: 'fixture-only', idDocumentFileName: 'fixture.pdf',
    } })
    const base = { candidateId, status: 'REVOKED', expiresAt: new Date(Date.now() + 60_000) }
    const email = await db.comprehensiveExamInvitation.create({ data: {
      ...base, id: emailInviteId, token: randomBytes(32).toString('hex'), emailStatus: 'SENDING', whatsappStatus: 'NOT_ATTEMPTED',
    } })
    const ambiguous = await db.comprehensiveExamInvitation.create({ data: {
      ...base, id: ambiguousInviteId, token: randomBytes(32).toString('hex'), emailStatus: 'UNKNOWN', whatsappStatus: 'SENT',
    } })
    await db.comprehensiveExamInvitation.create({ data: {
      ...base, id: waInviteId, token: randomBytes(32).toString('hex'), emailStatus: 'SENT', whatsappStatus: 'SENDING',
    } })
    const emailClaimId = randomBytes(16).toString('hex')
    const emailClaim = { version: 1, candidateId, claimId: emailClaimId, state: 'CLAIMED' }
    await db.setting.create({ data: { key: emailKey, value: JSON.stringify(emailClaim) } })
    const action = (invitationId: string, body: object) => POST(new NextRequest('http://localhost/api/fixture', { method: 'POST', body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: examId, candidateId, invitationId }) })
    const restore = () => action(emailInviteId, { action: 'restore-email-checkpoint', expectedUpdatedAt: email.updatedAt.toISOString() })
    expect((await restore()).status).toBe(409)
    await db.setting.update({ where: { key: emailKey }, data: {
      value: JSON.stringify({ ...emailClaim, state: 'RETURNED', outcome: { status: 'SENT' } }),
    } })
    const restores = await Promise.all([restore(), restore()])
    expect(restores.map(r => r.status).sort()).toEqual([200, 409])
    const restored = await db.comprehensiveExamInvitation.findUniqueOrThrow({ where: { id: emailInviteId } })
    expect(restored).toMatchObject({ emailStatus: 'SENT', whatsappStatus: 'NOT_ATTEMPTED', status: 'REVOKED', lastSentAt: null })
    expect(await db.auditLog.count({ where: { entityId: emailInviteId, action: 'RESTORE_COMPREHENSIVE_EXAM_EMAIL_CHECKPOINT' } })).toBe(1)
    const closed = await action(emailInviteId, { action: 'close-unattempted', expectedUpdatedAt: restored.updatedAt.toISOString() })
    expect(closed.status).toBe(200)
    expect(await db.comprehensiveExamInvitation.findUniqueOrThrow({ where: { id: emailInviteId } })).toMatchObject({
      emailStatus: 'SENT', whatsappStatus: 'SKIPPED', status: 'REVOKED', lastSentAt: null,
    })

    const reconcile = () => action(ambiguousInviteId, {
      action: 'reconcile-delivery', channel: 'email', provider: 'RESEND', outcome: 'ACCEPTED',
      evidenceRef: 'synthetic-provider-proof', evidenceVerified: true, expectedUpdatedAt: ambiguous.updatedAt.toISOString(),
    })
    const reconciliations = await Promise.all([reconcile(), reconcile()])
    expect(reconciliations.map(r => r.status).sort()).toEqual([200, 409])
    expect(await db.comprehensiveExamInvitation.findUniqueOrThrow({ where: { id: ambiguousInviteId } })).toMatchObject({
      emailStatus: 'SENT', whatsappStatus: 'SENT', status: 'REVOKED', lastSentAt: null,
    })
    expect(await db.auditLog.count({ where: { entityId: ambiguousInviteId, action: 'RECONCILE_COMPREHENSIVE_EXAM_DELIVERY' } })).toBe(1)

    const claimId = randomBytes(16).toString('hex')
    const senderId = 'synthetic-pg-sender'
    const recipientId = '12025550100'
    const recipientFingerprint = createHmac('sha256', claimId).update(recipientId).digest('hex')
    await db.setting.create({ data: { key: waKey, value: JSON.stringify({ version: 1, claimId, senderId, recipientFingerprint }) } })
    const receipt = { callbackData: 'aact-exam-invite-v1:' + waInviteId + ':' + claimId,
      phoneNumberId: senderId, recipientId, id: 'wamid.' + prefix, status: 'delivered' }
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, recipientId: '12025550101' })).toBe(false)
    const receipts = await Promise.all([applyComprehensiveInviteWhatsAppReceipt(receipt),
      applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'read' }),
      applyComprehensiveInviteWhatsAppReceipt({ ...receipt, status: 'sent' })])
    expect(receipts).toEqual([true, true, true])
    expect(await applyComprehensiveInviteWhatsAppReceipt({ ...receipt, id: 'wamid.unrelated', status: 'read' })).toBe(false)
    expect(await db.comprehensiveExamInvitation.findUniqueOrThrow({ where: { id: waInviteId } })).toMatchObject({
      emailStatus: 'SENT', whatsappStatus: 'READ', status: 'REVOKED', lastSentAt: null,
    })
    expect(await db.comprehensiveExamInvitation.count({ where: { candidateId } })).toBe(3)
    expect(providerSubmissions).toBe(countBefore)
    console.log('INVITE_PG: restore, reconciliation and signed receipt races preserved one audit, channel isolation and no sends')
  } finally {
    fixtureAdmin = null
    await db.auditLog.deleteMany({ where: { entityId: { in: ids } } })
    await db.setting.deleteMany({ where: { key: { in: [emailKey, waKey] } } })
    await db.comprehensiveExamInvitation.deleteMany({ where: { id: { in: ids } } })
    await db.comprehensiveExamCandidate.deleteMany({ where: { id: candidateId } })
    await db.comprehensiveExam.deleteMany({ where: { id: examId } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: adminId } })
  }
}, 30_000)

// Observe PostgreSQL's actual blocking relationship; do not infer ordering
// from sleeps or from a mocked lock implementation.
async function waitForWaitlistLock(pid: number) {
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    const [state] = await db.$queryRaw<Array<{ blocked: boolean }>>`SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked`
    if (state?.blocked) return true
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return false
}

for (const withdrawalFirst of [true, false]) {
  pgTest(`PostgreSQL serializes waitlist ${withdrawalFirst ? 'withdrawal before email decision' : 'email decision before withdrawal'}`, async () => {
    const { leaveScholarshipWaitlist, notifyWaitlistForFreeSeats } = await import('../../src/lib/scholarship-waitlist')
    const prefix = 'audit-waitlist-' + randomUUID()
    const email = prefix + '@example.invalid'
    const priorFlag = process.env.SCHOLARSHIP_ORGANIZATION_ENABLED
    const withdrawalReady = deferred()
    const decisionReady = deferred()
    const allowWithdrawalCommit = deferred()
    const allowDecisionCommit = deferred()
    let withdrawalPid = 0
    let decisionPid = 0
    let definitionId: string | undefined
    let outboxId: string | undefined
    let leaving: Promise<unknown> | undefined
    let sending: Promise<unknown> | undefined
    fixtureWaitlistRecipient = email
    fixtureWaitlistSubmissions = 0
    process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
    try {
      await db.user.create({ data: { id: prefix, email, name: 'Synthetic waitlist student', role: 'STUDENT', status: 'ACTIVE', password: 'not-a-login' } })
      await db.program.create({ data: { id: prefix, slug: prefix, titleAr: 'Synthetic waitlist program', description: 'Isolated test only', category: 'DIPLOMA' } })
      const definition = await db.scholarshipDefinition.create({ data: {
        title: 'Synthetic waitlist campaign', scope: 'PROGRAM', coverage: 'TUITION',
        valueMode: 'PERCENT', value: 2500, reason: 'Isolated test only', active: true,
        programs: { create: { programId: prefix, seats: 1 } },
      } })
      definitionId = definition.id
      const entry = await db.scholarshipWaitlistEntry.create({ data: {
        definitionId: definition.id, userId: prefix, programId: prefix, status: 'WAITING',
      } })
      expect(await notifyWaitlistForFreeSeats(db, definition.id, prefix)).toBe(1)
      const row = await db.notificationOutbox.findUniqueOrThrow({ where: {
        idempotencyKey: 'waitlist-opening:' + entry.id + ':open:' + definition.id + ':' + prefix,
      } })
      outboxId = row.id
      expect(row).toMatchObject({ status: 'SENT', emailStatus: 'PENDING' })

      // Scope the dispatcher to this fixture; all writes and locks still
      // execute on the real Prisma/PostgreSQL transaction. Only the external
      // provider is replaced, and no other pending notification is selected.
      const dispatcher = {
        notificationOutbox: {
          findMany: (args: any) => db.notificationOutbox.findMany({ ...args, where: { ...args.where, id: row.id } }),
          updateMany: (args: any) => db.notificationOutbox.updateMany(args),
        },
        notificationOutboxRecipient: db.notificationOutboxRecipient,
        scholarshipWaitlistEntry: db.scholarshipWaitlistEntry,
        user: db.user,
        $transaction: (run: (tx: any) => Promise<unknown>) => db.$transaction(async tx => {
          const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
          decisionPid = backend.pid
          if (withdrawalFirst) decisionReady.release()
          return run({
            $queryRaw: tx.$queryRaw.bind(tx),
            scholarshipWaitlistEntry: tx.scholarshipWaitlistEntry,
            user: tx.user,
            notificationOutboxRecipient: {
              updateMany: async (args: any) => {
                if (!withdrawalFirst && args.data?.status === 'PROCESSING') {
                  // The actual dispatcher has already checked eligibility
                  // under the campaign lock. Pause just before its durable
                  // decision so the real withdrawal can contend for it.
                  decisionReady.release()
                  await allowDecisionCommit.promise
                }
                return tx.notificationOutboxRecipient.updateMany(args)
              },
            },
          })
        }, { timeout: 15000 }),
      }
      const leaveArgs = { userId: prefix, definitionId: definition.id }
      let blocked = false
      if (withdrawalFirst) {
        leaving = db.$transaction(async tx => {
          const result = await leaveScholarshipWaitlist(tx, leaveArgs)
          withdrawalReady.release()
          await allowWithdrawalCommit.promise
          return result
        }, { timeout: 15000 })
        await Promise.race([withdrawalReady.promise, leaving.then(() => { throw new Error('Withdrawal finished before its gate') })])
        sending = dispatchOutboxBatch(dispatcher)
        await Promise.race([decisionReady.promise, sending.then(() => { throw new Error('Dispatcher did not attempt the locked decision') })])
        blocked = await waitForWaitlistLock(decisionPid)
        allowWithdrawalCommit.release()
      } else {
        sending = dispatchOutboxBatch(dispatcher)
        await Promise.race([decisionReady.promise, sending.then(() => { throw new Error('Dispatcher did not reach the durable decision') })])
        const withdrawingClient = {
          $transaction: (run: (tx: any) => Promise<unknown>) => db.$transaction(async tx => {
            const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
            withdrawalPid = backend.pid
            withdrawalReady.release()
            return run(tx)
          }, { timeout: 15000 }),
        }
        leaving = leaveScholarshipWaitlist(withdrawingClient, leaveArgs)
        await Promise.race([withdrawalReady.promise, leaving.then(() => { throw new Error('Withdrawal did not take the campaign lock') })])
        blocked = await waitForWaitlistLock(withdrawalPid)
        allowDecisionCommit.release()
      }
      await leaving
      await sending
      expect(blocked).toBe(true)
      expect((await db.scholarshipWaitlistEntry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe('LEFT')
      const saved = await db.notificationOutbox.findUniqueOrThrow({ where: { id: row.id } })
      const deliveries = await db.notificationOutboxRecipient.findMany({ where: { outboxId: row.id } })
      expect(deliveries).toHaveLength(1)
      expect(deliveries[0]).toMatchObject({ recipientUserId: prefix,
        status: withdrawalFirst ? 'SKIPPED' : 'SENT', attempts: withdrawalFirst ? 0 : 1 })
      expect(saved.emailStatus).toBe(withdrawalFirst ? 'SKIPPED' : 'SENT')
      expect(fixtureWaitlistSubmissions).toBe(withdrawalFirst ? 0 : 1)
      await dispatchOutboxBatch(dispatcher)
      expect(fixtureWaitlistSubmissions).toBe(withdrawalFirst ? 0 : 1)
      // Preserve the platform notification already issued before either race.
      expect(await db.notification.count({ where: { userId: prefix, type: 'SCHOLARSHIP_WAITLIST_OPENING' } })).toBe(1)
      console.log('WAITLIST_EMAIL_PG: ' + (withdrawalFirst ? 'withdrawal wins; no provider attempt' : 'decision wins; one simulated provider attempt') + '; PostgreSQL lock contention observed')
    } finally {
      allowWithdrawalCommit.release()
      allowDecisionCommit.release()
      await Promise.allSettled([leaving, sending])
      fixtureWaitlistRecipient = null
      fixtureWaitlistSubmissions = 0
      if (priorFlag === undefined) delete process.env.SCHOLARSHIP_ORGANIZATION_ENABLED
      else process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = priorFlag
      if (outboxId) await db.notificationOutbox.deleteMany({ where: { id: outboxId } })
      if (definitionId) await db.scholarshipDefinition.deleteMany({ where: { id: definitionId } })
      await db.notification.deleteMany({ where: { userId: prefix } })
      await db.program.deleteMany({ where: { id: prefix } })
      await db.user.deleteMany({ where: { id: prefix } })
    }
  }, 30000)
}
