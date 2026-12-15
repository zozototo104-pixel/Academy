import { isAactTestEmail } from '@/lib/prod-safety'
import { enqueueOutbox } from '@/lib/outbox'

// Scholarship organization layer: seat reservations, expiry release and
// campaign waitlists. This module never touches the waiver ledger itself;
// it only reads waiver codes to judge liveness and moves the layer's own
// operation / waitlist rows.

export function scholarshipOrganizationEnabled(): boolean {
  return process.env.SCHOLARSHIP_ORGANIZATION_ENABLED === '1'
}

export const GRANT_OCCUPYING_STATUSES = ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] as const

// A waiver code is live when it was approved (the seat is consumed for
// good), or it is ISSUED/VERIFIED and not past its expiry — the same rule
// the organized eligibility checks apply to legacy codes.
export function isLiveWaiverCode(code: any, now = Date.now()): boolean {
  if (!code) return false
  if (code.status === 'APPROVED') return true
  if (code.status !== 'ISSUED' && code.status !== 'VERIFIED') return false
  return !code.expiresAt || new Date(code.expiresAt).getTime() > now
}

// Independent of ScholarshipGrantLink: the established issuer commits its
// waiver code before linking it to the organized operation. Treat unknown
// admission identity as unsafe, and propagate query failures (fail closed).
export async function hasLiveWaiverOnAdmission(client: any, admissionId: string): Promise<boolean> {
  if (!admissionId) return true
  const codes = await client.paymentWaiverCode.findMany({
    where: { payment: { is: { admissionId } } },
    select: { status: true, expiresAt: true },
  })
  return codes.some((code: any) => isLiveWaiverCode(code))
}

// Accreditation analogue of hasLiveWaiverOnAdmission: a live code on any
// invoice of this agent application. Unknown agent identity is unsafe.
export async function hasLiveWaiverOnAgent(client: any, agentId: string): Promise<boolean> {
  if (!agentId) return true
  const codes = await client.paymentWaiverCode.findMany({
    where: { payment: { is: { agentId } } },
    select: { status: true, expiresAt: true },
  })
  return codes.some((code: any) => isLiveWaiverCode(code))
}

export type StaleScope = {
  definitionId?: string
  definitionIds?: string[]
  programId?: string
  userId?: string
  agentId?: string
  operationIds?: string[]
}

// ISSUED operations whose linked codes are ALL dead (expired or terminal).
// Pure derivation: nothing is written. An operation with no links is never
// stale — it belongs to the incomplete-operation review path, not expiry.
export async function findStaleGrantOperations(client: any, scope: StaleScope) {
  const where: Record<string, any> = { status: 'ISSUED' }
  if (scope.definitionId) where.definitionId = scope.definitionId
  if (scope.definitionIds) where.definitionId = { in: scope.definitionIds }
  if (scope.programId) where.programId = scope.programId
  if (scope.userId) where.userId = scope.userId
  if (scope.agentId) where.agentId = scope.agentId
  if (scope.operationIds) where.id = { in: scope.operationIds }
  const operations = await client.scholarshipGrantOperation.findMany({
    where,
    select: { id: true, definitionId: true, programId: true, userId: true },
  })
  if (!operations.length) return []
  const links = await client.scholarshipGrantLink.findMany({
    where: { operationId: { in: operations.map((op: any) => op.id) } },
    select: { operationId: true, waiverCodeId: true, paymentId: true },
  })
  if (!links.length) return []
  const codes = await client.paymentWaiverCode.findMany({
    where: { id: { in: links.map((link: any) => link.waiverCodeId) } },
    select: { id: true, status: true, expiresAt: true },
  })
  const codeById = new Map(codes.map((code: any) => [code.id, code]))
  const linkedOperations = new Set<string>()
  const liveOperations = new Set<string>()
  const paymentIdsByOperation = new Map<string, Set<string>>()
  for (const link of links) {
    linkedOperations.add(link.operationId)
    if (isLiveWaiverCode(codeById.get(link.waiverCodeId))) liveOperations.add(link.operationId)
    if (link.paymentId) {
      if (!paymentIdsByOperation.has(link.operationId)) paymentIdsByOperation.set(link.operationId, new Set())
      paymentIdsByOperation.get(link.operationId)!.add(link.paymentId)
    }
  }
  // A resend replaces the code inside the engine BEFORE the route links the
  // replacement to this operation. During that gap the operation's linked
  // code is dead while a live replacement already exists on the same
  // invoice — the operation must not read as stale, or its seat is released
  // under a live code and the approval guard then refuses it forever. Any
  // live code on any of the operation's invoices (linked or not yet linked)
  // keeps the operation alive; the bias is always toward releasing late,
  // never toward releasing under a live code.
  const paymentIds = [...new Set(links.map((link: any) => link.paymentId).filter(Boolean))]
  if (paymentIds.length) {
    const paymentCodes = await client.paymentWaiverCode.findMany({
      where: { paymentId: { in: paymentIds } },
      select: { paymentId: true, status: true, expiresAt: true },
    })
    const livePayments = new Set(
      paymentCodes.filter((code: any) => isLiveWaiverCode(code)).map((code: any) => code.paymentId),
    )
    for (const [operationId, ids] of paymentIdsByOperation) {
      if ([...ids].some((paymentId) => livePayments.has(paymentId))) liveOperations.add(operationId)
    }
  }
  return operations.filter((op: any) => linkedOperations.has(op.id) && !liveOperations.has(op.id))
}

// Close every stale reservation in scope as CANCELLED, which returns its
// seat to the campaign pool and lifts the one-scholarship hold. Status-
// guarded, so concurrent closers cannot double-apply it.
// An old ISSUING operation with no link is *not* proof no code was created.
// The established issuer persists its code before the organized link; a crash
// in between can leave a live unlinked code. Report this state for manual
// reconciliation only. Never automatically release its reserved seat.
export const ABANDONED_ISSUING_AFTER_MS = 15 * 60 * 1000

export async function findAbandonedIssuingOperations(client: any, scope: StaleScope) {
  const where: any = {
    status: 'ISSUING',
    createdAt: { lt: new Date(Date.now() - ABANDONED_ISSUING_AFTER_MS) },
  }
  if (scope.definitionId) where.definitionId = scope.definitionId
  if (scope.definitionIds?.length) where.definitionId = { in: scope.definitionIds }
  if (scope.programId) where.programId = scope.programId
  if (scope.userId) where.userId = scope.userId
  if (scope.agentId) where.agentId = scope.agentId
  if (scope.operationIds?.length) where.id = { in: scope.operationIds }
  const ops = await client.scholarshipGrantOperation.findMany({ where, select: { id: true } })
  if (!ops.length) return []
  const links = await client.scholarshipGrantLink.findMany({
    where: { operationId: { in: ops.map((op: any) => op.id) } },
    select: { operationId: true },
  })
  const linked = new Set(links.map((link: any) => link.operationId))
  return ops.filter((op: any) => !linked.has(op.id))
}

export async function releaseStaleGrantOperations(client: any, scope: StaleScope) {
  // Only operations with linked codes proven dead can be auto-released.
  // Unlinked ISSUING records require explicit reconciliation with the code
  // issuer, even after the abandoned-operation diagnostic threshold.
  const candidates = await findStaleGrantOperations(client, scope)
  if (!candidates.length) return []
  const closedOps: any[] = []
  for (const candidate of candidates) {
    // Close one operation per transaction: lock its row, then RE-VALIDATE
    // liveness inside the lock before closing. A resend completing
    // between the outer scan and this close leaves a live code on the
    // operation's payments, the revalidation sees it, and the close is
    // aborted — a seat is never freed under a live code. When the caller
    // already runs inside a transaction, its client has no $transaction
    // of its own and the close runs directly under the outer transaction.
    const close = async (tx: any): Promise<boolean> => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM "ScholarshipGrantOperation" WHERE id = ${candidate.id} FOR UPDATE`
      }
      const stillStale = await findStaleGrantOperations(tx, { ...scope, operationIds: [candidate.id] })
      if (!stillStale.length) return false
      const result = await tx.scholarshipGrantOperation.updateMany({
        where: { id: candidate.id, status: { in: ['ISSUED', 'ISSUING'] } },
        data: { status: 'CANCELLED' },
      })
      return result.count === 1
    }
    let closed = false
    if (typeof client.$transaction === 'function') {
      closed = await client.$transaction(close).catch(() => false)
    } else {
      closed = await close(client).catch(() => false)
    }
    if (closed) closedOps.push(candidate)
  }
  return closedOps
}

// Seats currently held for one definition+program, discounting reservations
// that expiry has already ended (read-only; nothing is closed here).
export async function countOccupiedSeats(client: any, definitionId: string, programId: string): Promise<number> {
  const operations = await client.scholarshipGrantOperation.findMany({
    where: { definitionId, programId, status: { in: [...GRANT_OCCUPYING_STATUSES] } },
    select: { id: true },
  })
  if (!operations.length) return 0
  const stale = await findStaleGrantOperations(client, {
    operationIds: operations.map((op: any) => op.id),
  })
  return operations.length - stale.length
}

// The absolute one-scholarship rule, system-wide for one verified userId:
// an approved tuition waiver, a live tuition code, or an occupying
// organized operation on a tuition-covering definition — any program.
// Accreditation grants are a separate domain: an accreditation operation
// or code (agentId set) never counts as a student scholarship, and a
// student scholarship never blocks an accreditation grant.
export async function userHoldsScholarship(client: any, userId: string): Promise<boolean> {
  const operation = await client.scholarshipGrantOperation.findFirst({
    where: {
      userId,
      agentId: null,
      accreditationType: null,
      status: { in: [...GRANT_OCCUPYING_STATUSES] },
      definition: { is: { coverage: { in: ['TUITION', 'BOTH'] } } },
    },
    select: { id: true },
  })
  if (operation) {
    const stale = await findStaleGrantOperations(client, { operationIds: [operation.id] })
    if (!stale.length) return true
  }
  const codes = await client.paymentWaiverCode.findMany({
    where: {
      waiverType: { in: ['PARTIAL_TUITION', 'FULL_SCHOLARSHIP'] },
      payment: {
        is: {
          agentId: null,
          purpose: { in: ['APPLICATION_FEE', 'TUITION', 'TUITION_INSTALLMENT'] },
          OR: [{ userId }, { admission: { is: { userId } } }],
        },
      },
    },
    select: { id: true, status: true, expiresAt: true },
  })
  return codes.some((code: any) => isLiveWaiverCode(code))
}

// Anyone who now holds a scholarship leaves every waitlist automatically.
export async function pruneWaitlistForHolder(client: any, userId: string): Promise<void> {
  if (!(await userHoldsScholarship(client, userId))) return
  await client.scholarshipWaitlistEntry.updateMany({
    where: { userId, status: { in: ['WAITING', 'NOTIFIED'] } },
    data: { status: 'FULFILLED' },
  })
}

export class WaitlistError extends Error {
  status: number
  code: string
  constructor(message: string, status = 409, code = 'WAITLIST_ERROR') {
    super(message)
    this.status = status
    this.code = code
  }
}

async function loadCampaignForProgram(client: any, definitionId: string, programId: string) {
  const definition = await client.scholarshipDefinition.findUnique({
    where: { id: definitionId },
    include: { programs: { select: { programId: true, seats: true } } },
  })
  if (!definition) throw new WaitlistError('تعريف المنحة غير موجود', 404, 'WAITLIST_DEFINITION_MISSING')
  const program = (definition.programs || []).find((item: any) => item.programId === programId)
  if (!program) throw new WaitlistError('هذا البرنامج غير مشمول بهذه المنحة', 409, 'WAITLIST_PROGRAM_NOT_INCLUDED')
  return { definition, program }
}

function campaignOpen(definition: any): boolean {
  if (!definition.active) return false
  const now = Date.now()
  if (definition.startsAt && new Date(definition.startsAt).getTime() > now) return false
  if (definition.endsAt && new Date(definition.endsAt).getTime() < now) return false
  return true
}

// Record a student's interest in a campaign whose seats are currently full.
// Joining reserves nothing: a seat is only ever reserved at code issuance.
export async function joinScholarshipWaitlist(
  client: any,
  args: { userId: string; admissionId: string; definitionId: string },
) {
  if (!scholarshipOrganizationEnabled()) {
    throw new WaitlistError('تنظيم المنح غير مفعّل بعد', 503, 'GRANT_ORGANIZATION_NOT_READY')
  }
  // Issuance takes the user lock before the definition lock. Follow that
  // order, and share the definition lock with policy activation, edit and
  // deletion. Never read campaign availability outside the transaction.
  const join = async (tx: any) => {
    const users = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${args.userId} FOR UPDATE`
    if (users.length !== 1) throw new WaitlistError('حساب الطالب غير موجود', 403, 'WAITLIST_ADMISSION_MISMATCH')
    const locked = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (locked.length !== 1) throw new WaitlistError('تعريف المنحة غير موجود', 404, 'WAITLIST_DEFINITION_MISSING')
    const admission = await tx.admissionApplication.findUnique({
      where: { id: args.admissionId },
      select: { id: true, userId: true, programId: true },
    })
    if (!admission || admission.userId !== args.userId || !admission.programId) {
      throw new WaitlistError('طلب القبول غير مرتبط بحسابك أو بتخصص محدد', 403, 'WAITLIST_ADMISSION_MISMATCH')
    }
    const { definition, program } = await loadCampaignForProgram(tx, args.definitionId, admission.programId)
    if (!campaignOpen(definition)) {
      throw new WaitlistError('هذه المنحة مغلقة حاليًا ولا تقبل الانضمام لقائمة الانتظار', 409, 'WAITLIST_CAMPAIGN_CLOSED')
    }
    if (program.seats == null) {
      throw new WaitlistError('هذه المنحة بلا سقف مقاعد؛ لا حاجة لقائمة انتظار', 409, 'WAITLIST_UNCAPPED')
    }
    await pruneWaitlistForHolder(tx, args.userId)
    if (await userHoldsScholarship(tx, args.userId)) {
      return null // Commit the automatic pruning before reporting the refusal.
    }
    const occupied = await countOccupiedSeats(tx, args.definitionId, admission.programId)
    if (occupied < program.seats) {
      throw new WaitlistError('توجد مقاعد متاحة في هذه المنحة؛ الإصدار يتم عبر الإدارة مباشرة دون قائمة انتظار', 409, 'WAITLIST_SEATS_AVAILABLE')
    }
    const existing = await tx.scholarshipWaitlistEntry.findUnique({
      where: { definitionId_userId: { definitionId: args.definitionId, userId: args.userId } },
    })
    if (existing && (existing.status === 'WAITING' || existing.status === 'NOTIFIED')) return existing
    if (existing && existing.status === 'FULFILLED') {
      throw new WaitlistError('لديك منحة دراسية سارية؛ لا يمكن الانضمام لقائمة الانتظار', 409, 'WAITLIST_ALREADY_HOLDS_SCHOLARSHIP')
    }
    if (existing) {
      // Rejoining after leaving goes to the back of the queue.
      return tx.scholarshipWaitlistEntry.update({
        where: { id: existing.id },
        data: { status: 'WAITING', releaseKey: null, admissionId: args.admissionId, programId: admission.programId, createdAt: new Date() },
      })
    }
    return tx.scholarshipWaitlistEntry.create({
      data: {
        definitionId: args.definitionId, userId: args.userId,
        admissionId: args.admissionId, programId: admission.programId, status: 'WAITING',
      },
    })
  }
  // A root client starts a transaction; callers already in a transaction
  // retain the row locks until their outer transaction commits.
  const result = typeof client.$transaction === 'function' ? await client.$transaction(join) : await join(client)
  if (result === null) throw new WaitlistError('لديك منحة دراسية سارية؛ لا يمكن الانضمام لقائمة الانتظار', 409, 'WAITLIST_ALREADY_HOLDS_SCHOLARSHIP')
  return result
}

export async function leaveScholarshipWaitlist(client: any, args: { userId: string; definitionId: string }) {
  const leave = async (tx: any) => {
    // Share the campaign lock with invitation allocation and the outbox's
    // final decision to start an email attempt. Re-read the entry only
    // after acquiring it: a committed withdrawal must suppress delivery.
    const locked = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (locked.length !== 1) return null
    const existing = await tx.scholarshipWaitlistEntry.findUnique({
      where: { definitionId_userId: { definitionId: args.definitionId, userId: args.userId } },
    })
    if (!existing || (existing.status !== 'WAITING' && existing.status !== 'NOTIFIED')) return existing
    // A different scholarship operation may fulfill the entry without this
    // campaign lock. Do not overwrite such a concurrent terminal state.
    await tx.scholarshipWaitlistEntry.updateMany({
      where: { id: existing.id, status: { in: ['WAITING', 'NOTIFIED'] } },
      data: { status: 'LEFT' },
    })
    return tx.scholarshipWaitlistEntry.findUnique({
      where: { definitionId_userId: { definitionId: args.definitionId, userId: args.userId } },
    })
  }
  return typeof client.$transaction === 'function' ? client.$transaction(leave) : leave(client)
}

// When seats are free in an open campaign, invite the head of its waitlist:
// in registration order, one batch per opening, sized to the free seats.
// The invitation promises nothing — a seat is reserved only when the
// administration issues a code, and priority goes to whoever acts first.
// Dedupe is per opening (releaseKey) and per message (outbox key); missing
// an opening keeps the student's place for the next one.
export async function notifyWaitlistForFreeSeats(
  client: any,
  definitionId: string,
  programId: string,
): Promise<number> {
  if (!scholarshipOrganizationEnabled()) return 0
  // Serialize all campaign state transitions and invitations on the same
  // definition row, including callers already inside a transaction.
  // This also bounds concurrent invitations across all programs.
  const pass = (tx: any) => notifyWaitlistPass(tx, definitionId, programId)
  if (typeof client.$transaction === 'function') {
    try {
      return await client.$transaction(pass)
    } catch (error) {
      console.error('Waitlist notify pass failed under lock; a later pass will retry:', error)
      return 0
    }
  }
  return pass(client)
}

async function notifyWaitlistPass(
  client: any,
  definitionId: string,
  programId: string,
): Promise<number> {
  const locked = await client.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${definitionId} FOR UPDATE`
  if (locked.length !== 1) return 0
  const { definition, program } = await loadCampaignForProgram(client, definitionId, programId)
    .catch(() => ({ definition: null, program: null }))
  if (!definition || !program) return 0
  if (!campaignOpen(definition)) {
    await client.scholarshipWaitlistEntry.updateMany({
      where: { definitionId, programId, status: { in: ['WAITING', 'NOTIFIED'] } },
      data: { status: 'LEFT' },
    })
    return 0
  }
  if (program.seats == null) return 0
  const occupied = await countOccupiedSeats(client, definitionId, programId)
  const free = program.seats - occupied
  if (free <= 0) return 0
  const entries = await client.scholarshipWaitlistEntry.findMany({
    where: { definitionId, programId, status: { in: ['WAITING', 'NOTIFIED'] } },
    orderBy: { createdAt: 'asc' },
  })
  if (!entries.length) return 0
  const latestRelease = await client.scholarshipGrantOperation.findFirst({
    where: { definitionId, programId, status: 'CANCELLED' },
    orderBy: { updatedAt: 'desc' },
    select: { id: true },
  })
  const openingKey = latestRelease ? 'rel:' + latestRelease.id : 'open:' + definitionId + ':' + programId
  // Exclude accounts that cannot receive an invitation before allocating
  // the opening budget. Keep their queue history, but do not count old
  // invitations to currently inactive or suppressed accounts as used slots.
  const recipients = await client.user.findMany({
    where: { id: { in: [...new Set(entries.map((entry: any) => entry.userId))] }, status: 'ACTIVE' },
    select: { id: true, email: true },
  })
  const eligibleIds = new Set<string>(recipients.filter((user: any) => !isAactTestEmail(user.email)).map((user: any) => user.id))
  const alreadyInvited = entries.filter((entry: any) => eligibleIds.has(entry.userId)
    && entry.status === 'NOTIFIED' && entry.releaseKey === openingKey).length
  let slots = free - alreadyInvited
  if (slots <= 0) return 0
  let notified = 0
  for (const entry of entries) {
    if (slots <= 0) break
    if (!eligibleIds.has(entry.userId) || entry.releaseKey === openingKey) continue
    if (await userHoldsScholarship(client, entry.userId)) {
      await client.scholarshipWaitlistEntry.updateMany({
        where: { id: entry.id, status: { in: ['WAITING', 'NOTIFIED'] } },
        data: { status: 'FULFILLED' },
      })
      continue
    }
    // Recheck eligibility just before the claim, without acquiring a user
    // lock after the campaign lock (issuance acquires them in reverse order).
    const user = await client.user.findUnique({ where: { id: entry.userId, status: 'ACTIVE' }, select: { email: true } })
    if (!user || isAactTestEmail(user.email)) continue
    // Claim the entry BEFORE notifying: this guarded update is the
    // concurrency lock for the opening. Two callers racing the same
    // release (a cancellation hook and the hourly sweep, or two
    // cancellations) read the same waiting entries, but only the one
    // whose claim lands notifies — the loser sees count 0 and skips, so
    // no student is ever invited twice for the same opening.
    const claim = await client.scholarshipWaitlistEntry.updateMany({
      where: {
        id: entry.id,
        status: { in: ['WAITING', 'NOTIFIED'] },
        OR: [{ releaseKey: null }, { releaseKey: { not: openingKey } }],
      },
      data: { status: 'NOTIFIED', releaseKey: openingKey },
    })
    if (!claim.count) continue
    const title = 'مقعد متاح في منحة ' + definition.title
    const body = 'صار في مقعد مفتوح في منحة «' + definition.title + '» المشمول بها برنامجك. هذا تنبيه وليس حجزًا: المقعد يُحجز فقط عند إصدار كود المنحة من الإدارة، والأولوية لمن يبادر أولًا. تابع من لوحة الطالب أو تواصل مع الإدارة.'
    // Any failure must abort the enclosing transaction, including the
    // waitlist claim, outbox marker and platform notice. A manual repair
    // inside a failed PostgreSQL transaction cannot reliably roll back.
    const queued = await enqueueOutbox(client, {
      key: 'waitlist-opening:' + entry.id + ':' + openingKey,
      kind: 'SCHOLARSHIP_WAITLIST_OPENING',
      recipientUserId: entry.userId,
      title,
      body,
      link: '/dashboard',
    })
    if (!queued?.id) throw new Error('WAITLIST_OUTBOX_NOT_SAVED')
    const platformClaim = await client.notificationOutbox.updateMany({
      where: { id: queued.id, status: 'PENDING' },
      data: { status: 'SENT', sentAt: new Date() },
    })
    if (platformClaim.count === 1) {
      await client.notification.create({
        data: { userId: entry.userId, type: 'SCHOLARSHIP_WAITLIST_OPENING', title, body, link: '/dashboard' },
      })
    } else if (queued.status !== 'SENT') {
      throw new Error('WAITLIST_PLATFORM_CLAIM_LOST')
    }
    slots--
    notified++
  }
  return notified
}
