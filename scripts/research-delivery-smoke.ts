import { strict as assert } from 'node:assert'
import { createServer, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'

const url = new URL(process.env.DATABASE_URL || '')
if (url.hostname !== '127.0.0.1' || url.pathname !== '/academy_research_delivery_smoke' ||
    process.env.DIRECT_URL !== process.env.DATABASE_URL || process.env.NODE_ENV === 'production') {
  throw Error('Only a fresh disposable loopback research-delivery database is permitted')
}
if (['RESEND_API_KEY','SMTP_HOST','SMTP_PASS','SMTP_USER'].some(key => process.env[key])) {
  throw Error('External mail environment configuration is prohibited')
}
const addresses = {
  student: 'research-confirmed@student.example.test',
  admin: 'research-active@admin.example.test',
  disabled: 'research-disabled@student.example.test',
  rejected: 'research-retry@student.example.test',
  uncertain: 'research-unknown@student.example.test',
  changed: 'research-old@student.example.test',
  replacement: 'research-new@student.example.test',
  withdrawnAdmin: 'research-withdrawn@admin.example.test',
}
const allowed = new Set(Object.values(addresses))
const delivered = new Map<string, number>()
const rejectedOnce = new Set<string>()
const refuseInitially = new Set<string>([addresses.rejected, addresses.changed, addresses.withdrawnAdmin])
const sockets = new Set<Socket>()

// A real TCP SMTP sink, not a mock of nodemailer. All recipient addresses
// are explicitly allowlisted fixture mailboxes; no relay or onward delivery.
const server = createServer(socket => {
  sockets.add(socket)
  socket.setEncoding('utf8')
  socket.setTimeout(30_000, () => socket.destroy())
  socket.on('error', () => { socket.destroy() })
  socket.on('close', () => sockets.delete(socket))
  let pending = '', recipient = '', inData = false
  const reply = (line: string) => socket.write(line + '\r\n')
  reply('220 loopback.test ESMTP fixture')
  socket.on('data', data => {
    pending += String(data)
    if (pending.length > 1024*1024) { socket.destroy(); return }
    for (;;) {
      const end = pending.indexOf('\r\n')
      if (end < 0) break
      const line = pending.slice(0,end)
      pending = pending.slice(end+2)
      if (inData) {
        if (line !== '.') continue
        inData = false
        delivered.set(recipient,(delivered.get(recipient)||0)+1)
        if (recipient===addresses.uncertain) {
          // The sink has already accepted the message bytes. The sender
          // cannot prove acceptance because the final reply never arrives.
          socket.destroy()
          return
        }
        reply('250 2.0.0 queued locally')
        continue
      }
      if (/^(EHLO|HELO)\s/i.test(line)) { reply('250-loopback.test\r\n250 AUTH PLAIN'); continue }
      if (/^AUTH PLAIN(?:\s|$)/i.test(line)) { reply('235 2.7.0 authenticated'); continue }
      if (/^MAIL FROM:/i.test(line)) { recipient=''; reply('250 2.1.0 sender OK'); continue }
      if (/^RCPT TO:/i.test(line)) {
        recipient = (line.match(/<([^>]+)>/)?.[1]||'').toLowerCase()
        if (!allowed.has(recipient)) { reply('550 5.1.1 fixture address denied'); continue }
        if (refuseInitially.has(recipient) && !rejectedOnce.has(recipient)) {
          rejectedOnce.add(recipient); reply('450 4.2.0 synthetic temporary refusal'); continue
        }
        reply('250 2.1.5 recipient OK'); continue
      }
      if (/^DATA$/i.test(line) && allowed.has(recipient)) { inData=true; reply('354 end with dot'); continue }
      if (/^RSET$/i.test(line)) { recipient=''; inData=false; reply('250 reset'); continue }
      if (/^QUIT$/i.test(line)) { socket.end('221 closing\r\n'); return }
      if (/^NOOP$/i.test(line)) { reply('250 OK'); continue }
      reply('500 unsupported fixture command')
    }
  })
})

async function main() {
  await new Promise<void>((resolve,reject) => {
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  const { db } = await import('@/lib/db')
  try {
    assert.equal(await db.user.count(),0,'fresh fixture database required')
    assert.equal(await db.notificationOutbox.count(),0)
    const settings = {
      SMTP_HOST:'127.0.0.1', SMTP_PORT:String((server.address() as AddressInfo).port),
      SMTP_USER:'fixture@sender.example.test', SMTP_PASS:'fixture-only-password',
      SMTP_FROM:'fixture@sender.example.test', SMTP_NAME:'Local SMTP fixture',
      SMTP_ENABLED:'1', RESEND_API_KEY:'', MAIL_FROM:'', RESEND_FROM:'',
    }
    for (const [key,value] of Object.entries(settings)) await db.setting.upsert({where:{key},create:{key,value},update:{value}})
    const ids={student:'smoke-student',admin:'smoke-admin',disabled:'smoke-disabled',rejected:'smoke-rejected',uncertain:'smoke-uncertain'}
    await db.user.createMany({data:[
      {id:ids.student,role:'STUDENT',email:'research-login@student.example.test',notificationEmail:addresses.student,status:'ACTIVE',name:'Synthetic student',password:'not-a-login'},
      {id:ids.admin,role:'ADMIN',email:addresses.admin,status:'ACTIVE',name:'Synthetic admin',password:'not-a-login'},
      {id:ids.disabled,role:'STUDENT',email:addresses.disabled,status:'INACTIVE',name:'Synthetic disabled',password:'not-a-login'},
      {id:ids.rejected,role:'STUDENT',email:addresses.rejected,status:'ACTIVE',name:'Synthetic retry',password:'not-a-login'},
      {id:ids.uncertain,role:'STUDENT',email:addresses.uncertain,status:'ACTIVE',name:'Synthetic uncertain',password:'not-a-login'},
    ]})
    const { enqueueOutbox,dispatchOutboxBatch } = await import('@/lib/outbox')
    const events=[
      {key:'smoke-eligibility',kind:'THESIS_ELIGIBLE',recipientUserId:ids.student},
      {key:'smoke-report',kind:'THESIS',recipientUserId:ids.student},
      {key:'smoke-defense',kind:'DEFENSE',recipientUserId:ids.student},
      {key:'smoke-graduation',kind:'GRADUATION_READY_FOR_REVIEW',recipientRole:'ADMINS' as const},
      {key:'smoke-disabled-notice',kind:'DEFENSE',recipientUserId:ids.disabled},
      {key:'smoke-rejected-notice',kind:'DEFENSE',recipientUserId:ids.rejected},
      {key:'smoke-unknown-notice',kind:'DEFENSE',recipientUserId:ids.uncertain},
    ]
    for (const event of events) {
      const input={...event,title:'Synthetic research notice',body:'Fixture only, no student data',link:'/dashboard'}
      await enqueueOutbox(db,input)
      await enqueueOutbox(db,input)
    }
    assert.equal(await db.notificationOutbox.count(),events.length)
    await Promise.all([dispatchOutboxBatch(db),dispatchOutboxBatch(db)])
    const load=(key:string)=>db.notificationOutbox.findUniqueOrThrow({where:{idempotencyKey:key},include:{recipients:true}})
    const first=await load('smoke-unknown-notice')
    assert.equal(first.emailStatus,'FAILED')
    assert.equal(first.lastError,'RECIPIENT_DELIVERY_UNKNOWN_REQUIRES_REVIEW')
    assert.equal(first.recipients[0]?.status,'UNKNOWN')
    assert.equal((await load('smoke-rejected-notice')).recipients[0]?.status,'FAILED')
    await dispatchOutboxBatch(db)
    await dispatchOutboxBatch(db)
    assert.equal(delivered.get(addresses.student),3)
    assert.equal(delivered.get(addresses.admin),1)
    assert.equal(delivered.get(addresses.rejected),1)
    assert.equal(delivered.get(addresses.uncertain),1)
    assert.equal(delivered.get(addresses.disabled),undefined)
    for (const key of ['smoke-eligibility','smoke-report','smoke-defense','smoke-graduation','smoke-rejected-notice']) {
      const event=await load(key)
      assert.equal(event.emailStatus,'SENT')
      assert.equal(event.recipients.length,1)
      assert.equal(event.recipients[0]?.status,'SENT')
    }
    const student=await load('smoke-defense')
    assert.equal(student.recipients[0]?.email,addresses.student)
    const skipped=await load('smoke-disabled-notice')
    assert.equal(skipped.emailStatus,'SKIPPED')
    assert.equal(skipped.recipients.length,0)
    const unknown=await load('smoke-unknown-notice')
    assert.equal(unknown.recipients[0]?.status,'UNKNOWN')
    assert.equal(unknown.recipients[0]?.attempts,1)
    assert.equal(await db.notification.count({where:{userId:ids.student}}),3)
    assert.equal(await db.notification.count({where:{userId:ids.admin}}),1)
    assert.equal(await db.notification.count({where:{userId:ids.disabled}}),0)
    assert.equal(await db.notification.count({where:{userId:ids.rejected}}),1)
    assert.equal(await db.notification.count({where:{userId:ids.uncertain}}),1)
    // Test authority/address changes against the actual transport, not merely
    // a mocked mailer. Both old addresses receive a definitive refusal first.
    const changedId='smoke-changed-address', withdrawnId='smoke-withdrawn-admin'
    await db.user.createMany({data:[
      {id:changedId,role:'STUDENT',email:'research-changed-login@student.example.test',notificationEmail:addresses.changed,status:'ACTIVE',name:'Synthetic changed mailbox',password:'not-a-login'},
      {id:withdrawnId,role:'ADMIN',email:addresses.withdrawnAdmin,status:'ACTIVE',name:'Synthetic withdrawn administrator',password:'not-a-login'},
    ]})
    await enqueueOutbox(db,{key:'smoke-address-change',kind:'DEFENSE',recipientUserId:changedId,title:'Synthetic private notice',body:'Fixture only',link:'/dashboard'})
    await enqueueOutbox(db,{key:'smoke-admin-withdrawal',kind:'GRADUATION_READY_FOR_REVIEW',recipientRole:'ADMINS',title:'Synthetic admin notice',body:'Fixture only',link:'/dashboard'})
    await dispatchOutboxBatch(db)
    assert.equal((await load('smoke-address-change')).recipients[0]?.status,'FAILED')
    assert.equal((await load('smoke-admin-withdrawal')).recipients.find(r=>r.recipientUserId===withdrawnId)?.status,'FAILED')
    assert.ok(rejectedOnce.has(addresses.changed) && rejectedOnce.has(addresses.withdrawnAdmin))
    assert.equal(delivered.get(addresses.admin),2)
    await db.user.update({where:{id:changedId},data:{notificationEmail:addresses.replacement}})
    await db.user.update({where:{id:withdrawnId},data:{role:'STUDENT'}})
    await Promise.all([dispatchOutboxBatch(db),dispatchOutboxBatch(db)])
    await dispatchOutboxBatch(db)
    const changed=await load('smoke-address-change')
    assert.equal(changed.emailStatus,'SKIPPED')
    assert.equal(changed.recipients.length,1)
    assert.equal(changed.recipients[0]?.email,addresses.changed)
    assert.equal(changed.recipients[0]?.status,'SKIPPED')
    assert.equal(changed.recipients[0]?.attempts,1)
    const withdrawn=await load('smoke-admin-withdrawal')
    assert.equal(withdrawn.emailStatus,'SENT')
    assert.equal(withdrawn.recipients.length,2)
    assert.equal(withdrawn.recipients.find(r=>r.recipientUserId===withdrawnId)?.status,'SKIPPED')
    assert.equal(withdrawn.recipients.find(r=>r.recipientUserId===ids.admin)?.status,'SENT')
    assert.equal(delivered.get(addresses.changed),undefined)
    assert.equal(delivered.get(addresses.replacement),undefined)
    assert.equal(delivered.get(addresses.withdrawnAdmin),undefined)
    assert.equal(delivered.get(addresses.admin),2)
    // Exercise the actual reminder producer and transport, not a synthetic
    // event alone. A removed member can remain an ACTIVE supervisor.
    const committeeMailbox = 'research-committee@supervisor.example.test'
    allowed.add(committeeMailbox)
    refuseInitially.add(committeeMailbox)
    const committeeId = 'smoke-reminder-member', researchId = 'smoke-reminder-research'
    const sessionId = 'smoke-reminder-session'
    const scheduledAt = new Date(Date.now() + 60 * 60_000)
    await db.user.create({ data: {
      id: committeeId, role: 'SUPERVISOR', email: committeeMailbox, status: 'ACTIVE',
      name: 'Synthetic committee member', password: 'not-a-login',
    } })
    await db.program.create({ data: { id: researchId, slug: researchId, titleAr: 'Synthetic programme', description: 'Fixture only', category: 'MASTERS' } })
    await db.admissionApplication.create({ data: {
      id: researchId, reference: researchId, fullName: 'Synthetic student',
      email: 'research-login@student.example.test', phone: '123', country: 'PS',
      education: 'MASTER', program: 'Synthetic programme', programId: researchId,
      userId: ids.student, status: 'SCHEDULED',
    } })
    await db.thesisSubmission.create({ data: {
      id: researchId, userId: ids.student, admissionId: researchId,
      title: 'Synthetic research', abstract: 'Fixture only', status: 'SCHEDULED',
      fileVersion: 1, planVersion: 1, defenseMode: 'ACADEMY', defenseDate: scheduledAt,
      extractionCoverage: { fileVersion: 1, reportGeneration: 'fixture-generation' },
    } })
    await db.defenseSession.create({ data: {
      id: sessionId, thesisId: researchId, admissionId: researchId,
      fileVersion: 1, planVersion: 1, attempt: 1, title: 'Synthetic research',
      scheduledAt, mode: 'ACADEMY', state: 'SCHEDULED', reportGeneration: 'fixture-generation',
      committeeRevision: 1, lifecycleRevision: 0, chairUserId: ids.admin, quorum: 1,
      configuredAt: new Date(), createdById: ids.admin,
      members: { create: [
        { userId: ids.admin, nameSnapshot: 'Synthetic chair' },
        { userId: committeeId, nameSnapshot: 'Synthetic member' },
      ] },
    } })
    const { queueDefenseCommitteeReminder } = await import('@/lib/defense-reminders')
    const key = (revision: number, userId: string) => 'defense-committee-reminder:' + sessionId + ':' + revision + ':0:' + userId
    assert.equal((await queueDefenseCommitteeReminder(db,sessionId)).added,2)
    assert.equal((await queueDefenseCommitteeReminder(db,sessionId)).added,0)
    const adminBefore = await db.notification.count({ where: { userId: ids.admin } })
    await dispatchOutboxBatch(db)
    assert.equal((await load(key(1,ids.admin))).emailStatus,'SENT')
    assert.equal((await load(key(1,committeeId))).recipients[0]?.status,'FAILED')
    assert.equal(delivered.get(addresses.admin),3)
    assert.ok(rejectedOnce.has(committeeMailbox))
    await db.$transaction(async tx => {
      await tx.defenseCommitteeMember.deleteMany({ where: { sessionId, userId: committeeId } })
      await tx.defenseSession.update({ where: { id: sessionId }, data: { committeeRevision: 2 } })
    })
    assert.equal((await queueDefenseCommitteeReminder(db,sessionId)).added,1)
    // The second notice has not been dispatched when the appointment is postponed.
    await db.defenseSession.update({ where: { id: sessionId }, data: { state: 'POSTPONED', lifecycleRevision: 1 } })
    await Promise.all([dispatchOutboxBatch(db),dispatchOutboxBatch(db)])
    const removed = await load(key(1,committeeId))
    assert.equal(removed.emailStatus,'SKIPPED')
    assert.equal(removed.recipients[0]?.status,'SKIPPED')
    assert.equal(removed.recipients[0]?.attempts,1)
    const postponed = await load(key(2,ids.admin))
    assert.equal(postponed.emailStatus,'SKIPPED')
    assert.equal(postponed.recipients.length,0)
    assert.equal(delivered.get(committeeMailbox),undefined)
    assert.equal(delivered.get(addresses.admin),3)
    assert.equal(await db.notification.count({ where: { userId: ids.admin } }),adminBefore+1)
    assert.equal(await db.notification.count({ where: { userId: committeeId } }),1)
    // A second attempt exercises a real cancellation-versus-email-retry
    // race. A definitive refusal first leaves a retryable ledger entry.
    const raceId = sessionId + '-race'
    await db.defenseSession.create({ data: {
      id: raceId, thesisId: researchId, admissionId: researchId,
      fileVersion: 1, planVersion: 1, attempt: 2, title: 'Synthetic research',
      scheduledAt, mode: 'ACADEMY', state: 'SCHEDULED', reportGeneration: 'fixture-generation',
      committeeRevision: 1, lifecycleRevision: 0, chairUserId: ids.admin, quorum: 1,
      configuredAt: new Date(), createdById: ids.admin,
      members: { create: [{ userId: ids.admin, nameSnapshot: 'Synthetic chair' }] },
    } })
    const raceKey = 'defense-committee-reminder:' + raceId + ':1:0:' + ids.admin
    refuseInitially.add(addresses.admin)
    assert.equal((await queueDefenseCommitteeReminder(db, raceId)).added, 1)
    await dispatchOutboxBatch(db)
    const beforeRace = await load(raceKey)
    assert.equal(beforeRace.emailStatus, 'FAILED')
    assert.equal(beforeRace.recipients[0]?.attempts, 1)
    assert.equal(delivered.get(addresses.admin), 3)
    const platformBeforeRace = await db.notification.count({ where: { userId: ids.admin } })
    let releaseCancel!: () => void
    let acquired!: () => void
    const release = new Promise<void>(resolve => { releaseCancel = resolve })
    const locked = new Promise<void>(resolve => { acquired = resolve })
    const cancellation = db.$transaction(async tx => {
      // Exact production lock order used by lockedResearch().
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${researchId} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "ThesisSubmission" WHERE id = ${researchId} FOR UPDATE`
      acquired()
      await release
      await tx.defenseSession.update({ where: { id: raceId }, data: { state: 'CANCELLED', lifecycleRevision: 1 } })
    }, { timeout: 20_000 })
    await Promise.race([locked, cancellation.then(() => { throw Error('Cancellation did not acquire its locks') })])
    const retry = dispatchOutboxBatch(db)
    try {
      // Confirm genuine overlap in PostgreSQL, not an arbitrary sleep:
      // the retry worker must wait for the held research admission lock.
      let waiting = false
      for (let attempt = 0; attempt < 50; attempt++) {
        const rows = await db.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE '%AdmissionApplication%' AND query LIKE '%FOR UPDATE%'
        ) AS waiting`
        if (rows[0]?.waiting) { waiting = true; break }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.equal(waiting, true, 'Email claim must wait for the cancellation transaction')
    } finally {
      releaseCancel()
      await Promise.all([cancellation, retry])
    }
    const cancelled = await load(raceKey)
    assert.equal(cancelled.emailStatus, 'SKIPPED')
    assert.equal(cancelled.recipients[0]?.status, 'SKIPPED')
    assert.equal(cancelled.recipients[0]?.attempts, 1)
    assert.equal((await queueDefenseCommitteeReminder(db, raceId)).added, 0)
    assert.equal(await db.notification.count({ where: { userId: ids.admin } }), platformBeforeRace)
    assert.equal(delivered.get(addresses.admin), 3)
    console.log('PASS: real loopback SMTP and PostgreSQL: exact recipients, no duplicate dispatch, explicit rejection retry, unknown acceptance never replayed, changed mailbox and withdrawn admin never retried, removed committee member and postponed appointment suppressed')
    // The existing title producers have their own route integration tests.
    // Here exercise their exact queued keys with actual PostgreSQL + SMTP,
    // including a pending offer, an already failed retry, and a revoked mandate.
    const titleStudentId = 'smoke-title-student'
    const titleMailbox = 'research-title@student.example.test'
    allowed.add(titleMailbox)
    refuseInitially.add(titleMailbox)
    await db.user.create({ data: { id: titleStudentId, email: titleMailbox, role: 'STUDENT',
      status: 'ACTIVE', name: 'Synthetic title student', password: 'not-a-login' } })
    async function titleScope(id: string) {
      await db.program.create({ data: { id, slug: id, titleAr: 'Synthetic title programme', description: 'Fixture only', category: 'MASTERS' } })
      await db.admissionApplication.create({ data: {
        id, reference: id, fullName: 'Synthetic title student', email: titleMailbox, phone: '123',
        country: 'PS', education: 'MASTER', program: 'Synthetic title programme', programId: id,
        userId: titleStudentId, supervisorId: committeeId, status: 'THESIS',
      } })
      return { admissionId: id, programId: id, userId: titleStudentId }
    }
    const offerScope = await titleScope('smoke-title-offers')
    async function offer(id: string) {
      await db.thesisTitleSuggestion.create({ data: { ...offerScope, id, title: 'Synthetic optional research title',
        rationale: 'Synthetic academic rationale', proposedById: ids.admin, proposedByName: 'Synthetic admin', proposedByRole: 'ADMIN' } })
      return enqueueOutbox(db, { key: 'thesis-title-suggestion:' + id, kind: 'THESIS',
        recipientUserId: titleStudentId, title: 'Synthetic optional title notice', body: 'Fixture only', link: '/dashboard' })
    }
    await offer('smoke-title-retry')
    await dispatchOutboxBatch(db)
    const failedOffer = await load('thesis-title-suggestion:smoke-title-retry')
    assert.equal(failedOffer.emailStatus, 'FAILED')
    assert.equal(failedOffer.recipients[0]?.attempts, 1)
    assert.equal(delivered.get(titleMailbox), undefined)
    assert.equal(await db.notification.count({ where: { userId: titleStudentId } }), 1)
    await offer('smoke-title-before-dispatch')
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${offerScope.admissionId} FOR UPDATE`
      await tx.thesisTitleSuggestion.updateMany({
        where: { id: { in: ['smoke-title-retry', 'smoke-title-before-dispatch'] } },
        data: { status: 'WITHDRAWN' },
      })
    })
    const mandateScope = await titleScope('smoke-title-mandate')
    const mandateId = 'smoke-title-released'
    await db.thesisTopicRequest.create({ data: { ...mandateScope, id: mandateId,
      proposedTitle: 'Synthetic assigned research title', status: 'APPROVED', mandatoryPolicyRef: 'FIXTURE-POLICY' } })
    const mandateKey = 'thesis-mandatory-title:' + mandateId
    await enqueueOutbox(db, { key: mandateKey + ':assigned', kind: 'THESIS', recipientUserId: titleStudentId,
      title: 'Synthetic mandate notice', body: 'Fixture only' })
    await enqueueOutbox(db, { key: mandateKey + ':supervisor', kind: 'THESIS', recipientUserId: committeeId,
      title: 'Synthetic mandate supervisor notice', body: 'Fixture only' })
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${mandateScope.admissionId} FOR UPDATE`
      await tx.thesisTopicRequest.update({ where: { id: mandateId }, data: {
        mandatoryRevokedAt: new Date(), mandatoryRevokedById: ids.admin, mandatoryRevocationReason: 'Synthetic release',
      } })
      await enqueueOutbox(tx, { key: mandateKey + ':revoked', kind: 'THESIS', recipientUserId: titleStudentId,
        title: 'Synthetic historical release notice', body: 'Fixture only' })
    })
    await offer('smoke-title-still-offered')
    const supervisorBeforeTitles = await db.notification.count({ where: { userId: committeeId } })
    await Promise.all([dispatchOutboxBatch(db), dispatchOutboxBatch(db)])
    await dispatchOutboxBatch(db)
    for (const staleKey of ['thesis-title-suggestion:smoke-title-before-dispatch', mandateKey + ':assigned', mandateKey + ':supervisor']) {
      const suppressed = await load(staleKey)
      assert.equal(suppressed.emailStatus, 'SKIPPED')
      assert.equal(suppressed.recipients.length, 0)
    }
    const withdrawnRetry = await load('thesis-title-suggestion:smoke-title-retry')
    assert.equal(withdrawnRetry.emailStatus, 'SKIPPED')
    assert.equal(withdrawnRetry.recipients[0]?.status, 'SKIPPED')
    assert.equal(withdrawnRetry.recipients[0]?.attempts, 1)
    assert.equal((await load('thesis-title-suggestion:smoke-title-still-offered')).emailStatus, 'SENT')
    assert.equal((await load(mandateKey + ':revoked')).emailStatus, 'SENT')
    assert.equal(delivered.get(titleMailbox), 2)
    assert.equal(await db.notification.count({ where: { userId: titleStudentId } }), 3)
    assert.equal(await db.notification.count({ where: { userId: committeeId } }), supervisorBeforeTitles)
    assert.equal(delivered.get(committeeMailbox), undefined)
    const releasedTitle = await db.thesisTopicRequest.findUniqueOrThrow({ where: { id: mandateId } })
    assert.equal(releasedTitle.status, 'APPROVED')
    assert.ok(releasedTitle.mandatoryRevokedAt)
    console.log('PASS: title withdrawals and mandatory release suppress stale platform/email delivery and retries; valid and historical release notices still deliver')
    console.log('PASS: concurrent cancellation wins the locked email-retry decision; no additional SMTP delivery')
  } finally {
    await db.$disconnect()
  }
}
main().catch(error=>{
  console.error('Research delivery smoke failed:',error instanceof Error?error.message:'unknown error')
  process.exitCode=1
}).finally(()=>{
  for(const socket of sockets) socket.destroy()
  server.close()
})
