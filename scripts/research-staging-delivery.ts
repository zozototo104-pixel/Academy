import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'

// Deliberately manual, using only an approved external staging mailbox and
// a dedicated staging Resend credential. Never run against a real academy DB.
async function main() {
  assert.equal(process.env.ACADEMY_RESEARCH_EXTERNAL_MAIL, '1', 'Explicit external staging authorization required')
  const dbUrl = new URL(process.env.DATABASE_URL || '')
  assert.equal(dbUrl.hostname, '127.0.0.1')
  assert.equal(dbUrl.pathname, '/academy_research_external_mail_smoke')
  assert.equal(process.env.DIRECT_URL, process.env.DATABASE_URL)
  assert.notEqual(process.env.NODE_ENV, 'production')
  const mailbox = (process.env.RESEARCH_STAGING_MAILBOX || '').trim().toLowerCase()
  if (!/^[^\s@,;<>:"()[\]\\]+@[^\s@,;<>:"()[\]\\]+\.[^\s@,;<>:"()[\]\\]+$/.test(mailbox) ||
      /(?:\.test|\.invalid|\.example|\.localhost)$/.test(mailbox)) throw Error('One authorized external staging mailbox is required')
  if (!process.env.RESEND_API_KEY?.trim() || !process.env.MAIL_FROM?.trim()) throw Error('Dedicated staging mail provider configuration required')
  if (Object.keys(process.env).some(key => /^SMTP_|^AACT_S3_/.test(key) && process.env[key])) throw Error('Other mail/storage configuration prohibited')
  const { db } = await import('@/lib/db')
  try {
    assert.equal(await db.user.count(), 0, 'Fresh disposable DB required')
    assert.equal(await db.notificationOutbox.count(), 0)
    assert.equal(await db.notification.count(), 0)
    assert.equal(await db.emailLog.count(), 0)
    assert.equal(await db.setting.count({ where: { key: { in: ['SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASS','SMTP_FROM','SMTP_ENABLED','RESEND_API_KEY','MAIL_FROM','RESEND_FROM'] } } }), 0, 'Database mail overrides prohibited')
    const studentId = 'external-mail-synthetic-student', adminId = 'external-mail-synthetic-admin'
    await db.user.createMany({ data: [
      { id: studentId, role: 'STUDENT', status: 'ACTIVE', email: 'external-student@example.test', notificationEmail: mailbox, name: 'Synthetic staging student', password: 'not-a-login' },
      { id: adminId, role: 'ADMIN', status: 'ACTIVE', email: 'external-admin@example.test', notificationEmail: mailbox, name: 'Synthetic staging admin', password: 'not-a-login' },
    ] })
    const runId = randomUUID()
    const { enqueueOutbox, dispatchOutboxBatch } = await import('@/lib/outbox')
    const events = [
      { kind: 'THESIS_ELIGIBLE', recipientUserId: studentId },
      { kind: 'THESIS', recipientUserId: studentId },
      { kind: 'DEFENSE', recipientUserId: studentId },
      { kind: 'GRADUATION_READY_FOR_REVIEW', recipientRole: 'ADMINS' as const },
    ]
    for (const event of events) {
      const input = { ...event, key: 'staging-' + runId + '-' + event.kind,
        title: 'Academy staging ' + runId + ' ' + event.kind,
        body: 'Synthetic verification only. No student data or academic decision.', link: '/dashboard' }
      await enqueueOutbox(db, input)
      await enqueueOutbox(db, input)
    }
    assert.equal(await db.notificationOutbox.count(), events.length)
    // Do not retry externally rejected or uncertain messages automatically
    // in this rehearsal. The loopback fixture exercises these failure modes.
    await dispatchOutboxBatch(db)
    const rows = await db.notificationOutbox.findMany({ include: { recipients: true } })
    assert.equal(rows.length, events.length)
    for (const event of events) {
      const row = rows.find(item => item.kind === event.kind)
      assert.ok(row, 'Missing event: ' + event.kind)
      assert.equal(row.status, 'SENT', 'Platform event missing: ' + event.kind)
      assert.equal(row.emailStatus, 'SENT', 'External provider did not confirm acceptance: ' + event.kind)
      assert.equal(row.recipients.length, 1)
      assert.ok(row.recipients[0].email === mailbox, 'Unexpected recipient')
      assert.equal(row.recipients[0].recipientUserId, event.kind === 'GRADUATION_READY_FOR_REVIEW' ? adminId : studentId)
      assert.equal(row.recipients[0].status, 'SENT')
      assert.equal(row.recipients[0].attempts, 1)
    }
    await dispatchOutboxBatch(db)
    assert.equal(await db.notification.count({ where: { userId: studentId } }), 3)
    assert.equal(await db.notification.count({ where: { userId: adminId } }), 1)
    assert.equal(await db.emailLog.count({ where: { status: 'SENT' } }), 4)
    assert.equal(await db.notificationOutboxRecipient.count({ where: { status: 'SENT', attempts: 1 } }), 4)
    console.log('Provider acceptance PASS for 4 synthetic notices; receipt confirmation still required.')
    console.log('Mailbox verification marker: ' + runId)
  } finally { await db.$disconnect() }
}
main().catch(() => {
  // Do not print provider messages, mailbox, database URLs or secrets.
  console.error('External staging delivery rehearsal failed; no acceptance claim. Inspect the authorized staging provider privately.')
  process.exitCode = 1
})
