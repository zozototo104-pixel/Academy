// Residual248 isolated tests: (1) abandoned STARTED attempt vs
// unpublish/archive, (2) late submit preempting an on-time submit
// whose reads were delayed. Real handler + real publish route from
// PR #248; only DB/auth/notify are faked.
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { readFileSync } from 'fs'

let exams: any[] = []
let programs: any[] = []
let questions: any[] = []
let candidates: any[] = []
let invitations: any[] = []
let attempts: any[] = []
let answers: any[] = []
let certificates: any[] = []
let users: any[] = []
let enrollments: any[] = []
let seq = 0
// One-shot gates to hold a chosen request mid-flight.
let gateInvitationRead: null | (() => Promise<void>) = null
let gateGradeClaim: null | (() => Promise<void>) = null

function matchAttemptWhere(a: any, where: any) {
  if (!where) return true
  if (where.id && a.id !== where.id) return false
  if (where.examId && a.examId !== where.examId) return false
  if (where.invitationId && a.invitationId !== where.invitationId) return false
  if (where.candidateId && a.candidateId !== where.candidateId) return false
  if (where.status && a.status !== where.status) return false
  if (where.passed !== undefined && a.passed !== where.passed) return false
  if (where.submissionReceivedAt === null && a.submissionReceivedAt != null) return false
  return true
}

const fakeDb: any = {
  $transaction: async (work: (tx: any) => Promise<any>) => work(fakeDb),
  $queryRaw: async () => [{ value: 42 }],
  program: { findUnique: async ({ where }: any) => programs.find((p) => p.id === where?.id) || null },
  comprehensiveExam: {
    findUnique: async ({ where }: any) => exams.find((e) => e.id === where?.id) || null,
    updateMany: async ({ where, data }: any) => {
      const row = exams.find((e) => e.id === where?.id && (!where.status || e.status === where.status))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    },
    update: async ({ where, data }: any) => {
      const row = exams.find((e) => e.id === where?.id)
      Object.assign(row, data)
      return row
    },
  },
  comprehensiveExamQuestion: {
    findMany: async ({ where, select }: any = {}) => {
      const rows = questions.filter((q) => (!where?.examId || q.examId === where.examId) && (!where?.status || q.status === where.status))
      if (!select) return rows
      return rows.map((q: any) => { const o: any = {}; for (const k of Object.keys(select)) if (select[k]) o[k] = q[k]; return o })
    },
    count: async ({ where }: any = {}) => questions.filter((q) => q.examId === where?.examId && q.status === where?.status).length,
  },
  comprehensiveExamInvitation: {
    findUnique: async ({ where, include }: any) => {
      if (gateInvitationRead) { const g = gateInvitationRead; gateInvitationRead = null; await g() }
      const row = invitations.find((i) => i.token === where?.token) || null
      if (!row) return null
      if (include?.candidate) {
        const cand = candidates.find((c) => c.id === row.candidateId)
        return { ...row, candidate: cand ? { ...cand } : null }
      }
      return row
    },
    updateMany: async ({ where, data }: any) => {
      const row = invitations.find((i) => i.id === where?.id && (!where.status || i.status === where.status))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    },
    count: async ({ where }: any = {}) =>
      invitations.filter((i) => i.status === where?.status && candidates.find((c) => c.id === i.candidateId)?.examId === where?.candidate?.examId).length,
  },
  comprehensiveExamAttempt: {
    findUnique: async ({ where }: any) => attempts.find((a) => matchAttemptWhere(a, where)) || null,
    findFirst: async ({ where }: any = {}) => attempts.find((a) => matchAttemptWhere(a, where)) || null,
    findMany: async ({ where }: any = {}) => attempts.filter((a) => matchAttemptWhere(a, where)),
    count: async ({ where }: any = {}) => attempts.filter((a) => matchAttemptWhere(a, where)).length,
    create: async ({ data }: any) => {
      const row = { score: null, passed: null, submittedAt: null, durationUsedMin: null, submissionReceivedAt: null, ...data }
      attempts.push(row)
      return row
    },
    updateMany: async ({ where, data }: any) => {
      if (data?.status === 'GRADED' && gateGradeClaim) { const g = gateGradeClaim; gateGradeClaim = null; await g() }
      let count = 0
      for (const row of attempts) if (matchAttemptWhere(row, where)) { Object.assign(row, data); count++ }
      return { count }
    },
  },
  comprehensiveExamAnswer: {
    deleteMany: async ({ where }: any) => { answers = answers.filter((a) => a.attemptId !== where?.attemptId); return { count: 0 } },
    createMany: async ({ data }: any) => { for (const r of data) answers.push({ id: `ans-${++seq}`, ...r }); return { count: data.length } },
  },
  comprehensiveExamCandidate: {
    findFirst: async ({ where }: any = {}) =>
      candidates.find((c) => (!where?.examId || c.examId === where.examId) && (!where?.nationalId || c.nationalId === where.nationalId) && (!where?.status?.not || c.status !== where.status.not) && (!where?.id?.not || c.id !== where.id.not)) || null,
  },
  certificate: {
    findFirst: async () => null,
    create: async ({ data }: any) => { const row = { id: `cert-${++seq}`, ...data }; certificates.push(row); return row },
  },
  user: {
    findUnique: async ({ where }: any = {}) => users.find((u) => (where?.id ? u.id === where.id : u.email === where?.email)) || null,
    create: async ({ data }: any) => { const row = { id: `user-${++seq}`, country: null, ...data }; users.push(row); return row },
    update: async ({ where, data }: any) => { const row = users.find((u) => u.id === where?.id); Object.assign(row, data); return row },
  },
  enrollment: {
    upsert: async ({ create, update }: any) => { const row = { id: `enr-${++seq}`, ...create, ...update }; enrollments.push(row); return row },
    update: async ({ where, data }: any) => { const row = enrollments.find((e) => e.id === where?.id); Object.assign(row, data); return row },
  },
  auditLog: { create: async ({ data }: any) => ({ id: `audit-${++seq}`, ...data }) },
}

mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/mailer', () => ({ emailTemplate: () => '', sendEmailDetailed: async () => 'SENT' }))
mock.module('@/lib/whatsapp-cloud', () => ({ sendOfficialWhatsAppTemplate: async () => ({ ok: true }) }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'admin-1', name: 'Admin' }) }))
mock.module('@/lib/notify', () => ({ audit: async () => {} }))
mock.module('@/lib/storage', () => ({ storeFileBuffer: async () => ({ key: 'k', mimeType: 'image/png', size: 1 }) }))

const lib = await import('../../src/lib/comprehensive-exam-phase2')
const handler = await import('../../src/app/api/comprehensive-exams/attempt/handler')
const publishRoute = await import('../../src/app/api/admin/comprehensive-exams/[id]/publish/route')

const T0 = Date.parse('2026-12-22T10:00:00.000Z')
const DEADLINE = T0 + 120 * 60_000
const GRACE_END = DEADLINE + 15_000

function reset() {
  programs = [
    { id: 'prog-1', titleAr: 'برنامج المعادلة', titleEn: 'Equivalency', slug: 's', category: 'SERVICE' },
    { id: 'spec-1', titleAr: 'دكتوراه', titleEn: 'PhD', category: 'DOCTORATE' },
  ]
  exams = [{ id: 'exam-1', programId: 'prog-1', specializationProgramId: 'spec-1', title: 'شامل', status: 'READY', durationMin: 120, passScore: 60 }]
  questions = [
    { id: 'q1', examId: 'exam-1', order: 0, type: 'MCQ', text: 'س1', options: JSON.stringify(['أ', 'ب']), correctAnswer: '1', status: 'APPROVED' },
    { id: 'q2', examId: 'exam-1', order: 1, type: 'TF', text: 'س2', options: JSON.stringify(['صح', 'خطأ']), correctAnswer: '0', status: 'APPROVED' },
  ]
  candidates = [{ id: 'cand-1', examId: 'exam-1', userId: 'user-1', fullName: 'أحمد', nationalId: '123', email: 'a@b.com', phone: '0599', status: 'APPROVED', reviewedById: 'admin-1' }]
  invitations = [{ id: 'inv-1', candidateId: 'cand-1', token: 'tok-1', expiresAt: new Date(T0 + 7 * 86400_000), status: 'PENDING' }]
  attempts = []; answers = []; certificates = []; enrollments = []
  users = [{ id: 'user-1', email: 'a@b.com', name: 'أحمد', role: 'STUDENT', status: 'ACTIVE', country: null, phone: null }]
  gateInvitationRead = null; gateGradeClaim = null
}
beforeEach(reset)

const getReq = () => new NextRequest('http://localhost/api/comprehensive-exams/attempt?token=tok-1')
const postReq = (body: any) => new NextRequest('http://localhost/api/comprehensive-exams/attempt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const publishReq = (action: string) => new NextRequest('http://localhost/api/admin/comprehensive-exams/exam-1/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
const publishCtx = { params: Promise.resolve({ id: 'exam-1' }) }

async function startAttemptAtT0() {
  const res = await handler.openAttempt(getReq(), T0)
  expect(res.status).toBe(200)
  attempts[0].startedAt = new Date(T0)
  const snapshot = lib.parseComprehensiveAttemptSnapshot(attempts[0].questionSnapshot)
  const display = lib.buildComprehensiveAttemptDisplay(attempts[0].id, snapshot)
  const correct = snapshot.map((sq: any) => {
    const dq = display.find((d: any) => d.questionId === sq.questionId)!
    return { questionId: sq.questionId, selectedOption: dq.displayOptions.indexOf(sq.options[Number(sq.correctAnswer)]) }
  })
  return correct
}

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((r) => { release = r })
  return { promise, release }
}

describe('residual 2 — late submit must not preempt on-time submit with delayed reads', () => {
  test('on-time submit held in invitation read; late submit runs first; on-time still grades', async () => {
    const correct = await startAttemptAtT0()
    const gate = deferred()
    gateInvitationRead = () => gate.promise
    const onTime = handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), GRACE_END - 1_000)
    await Bun.sleep(10) // on-time is now parked inside its reads
    const late = await handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), GRACE_END + 1)
    expect(late.status).toBe(410)
    gate.release()
    const res = await onTime
    expect(res.status).toBe(200)
    expect(attempts[0].status).toBe('GRADED')
    expect(certificates.length).toBe(1)
  })

  test('on-time submit held just before grade CAS; late submit runs first; on-time still grades', async () => {
    const correct = await startAttemptAtT0()
    const gate = deferred()
    gateGradeClaim = () => gate.promise
    const onTime = handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), GRACE_END - 1_000)
    await Bun.sleep(10)
    const late = await handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), GRACE_END + 1)
    expect(late.status).toBe(410)
    gate.release()
    const res = await onTime
    expect(res.status).toBe(200)
    expect(attempts[0].status).toBe('GRADED')
  })

  test('late submit alone is 410 and does not mutate attempt state', async () => {
    const correct = await startAttemptAtT0()
    const late = await handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), GRACE_END + 1)
    expect(late.status).toBe(410)
    expect(attempts[0].status).toBe('STARTED')
    expect(certificates.length).toBe(0)
  })
})

describe('residual 1 — abandoned STARTED attempt vs unpublish/archive', () => {
  test('abandoned attempt (deadline+grace long past, no submit) does not block unpublish forever', async () => {
    await startAttemptAtT0()
    // Candidate never returns. Reopen long after deadline: 410.
    const reopen = await handler.openAttempt(getReq(), DEADLINE + 3600_000)
    expect(reopen.status).toBe(410)
    const res = await publishRoute.POST(publishReq('unpublish'), publishCtx)
    expect(res.status).toBe(200)
    expect(exams[0].status).toBe('DRAFT')
    expect(attempts[0].status).toBe('EXPIRED')
  })

  test('abandoned attempt does not block archive', async () => {
    await startAttemptAtT0()
    const res = await publishRoute.POST(publishReq('archive'), publishCtx)
    expect(res.status).toBe(200)
    expect(exams[0].status).toBe('ARCHIVED')
    expect(attempts[0].status).toBe('EXPIRED')
  })

  test('genuinely running attempt still blocks unpublish and archive', async () => {
    await startAttemptAtT0()
    attempts[0].startedAt = new Date() // just started, well inside duration
    const unpub = await publishRoute.POST(publishReq('unpublish'), publishCtx)
    expect(unpub.status).toBe(409)
    expect(attempts[0].status).toBe('STARTED')
    const arch = await publishRoute.POST(publishReq('archive'), publishCtx)
    expect(arch.status).toBe(409)
    expect(attempts[0].status).toBe('STARTED')
  })
})

describe('expiry sweep boundaries (deadline + 15s grace + 5min safety)', () => {
  test('inside safety margin: still blocks, attempt untouched', async () => {
    await startAttemptAtT0()
    // deadline+grace+margin is 60s in the future relative to now
    attempts[0].startedAt = new Date(Date.now() - 120 * 60_000 - 15_000 - 5 * 60_000 + 60_000)
    const res = await publishRoute.POST(publishReq('unpublish'), publishCtx)
    expect(res.status).toBe(409)
    expect(attempts[0].status).toBe('STARTED')
  })
  test('past safety margin: expires and unpublishes', async () => {
    await startAttemptAtT0()
    attempts[0].startedAt = new Date(Date.now() - 120 * 60_000 - 15_000 - 5 * 60_000 - 60_000)
    const res = await publishRoute.POST(publishReq('unpublish'), publishCtx)
    expect(res.status).toBe(200)
    expect(attempts[0].status).toBe('EXPIRED')
  })
  test('frozen duration wins over later exam edit (no early expiry)', async () => {
    await startAttemptAtT0() // snapshot durationMin=120
    exams[0].durationMin = 10 // admin shortens exam afterwards
    attempts[0].startedAt = new Date(Date.now() - 30 * 60_000) // past 10min, inside frozen 120min
    const res = await publishRoute.POST(publishReq('archive'), publishCtx)
    expect(res.status).toBe(409)
    expect(attempts[0].status).toBe('STARTED')
  })
  test('expired attempt is never revived by an on-time-receipt submit', async () => {
    const correct = await startAttemptAtT0()
    attempts[0].status = 'EXPIRED'
    const res = await handler.submitAttempt(postReq({ token: 'tok-1', answers: correct }), DEADLINE - 1_000)
    expect(res.status).toBe(410)
    expect(attempts[0].status).toBe('EXPIRED')
    expect(certificates.length).toBe(0)
  })
})

describe('submit-request lifetime bound vs expiry safety margin', () => {
  test('both submit entry routes cap maxDuration below the safety margin', async () => {
    const { ATTEMPT_EXPIRY_SAFETY_MS } = await import('../../src/lib/comprehensive-exam-expiry')
    for (const path of [
      'src/app/api/comprehensive-exams/attempt/route.ts',
      'src/app/api/campus/exam-invitations/route.ts',
    ]) {
      const src = readFileSync(path, 'utf8')
      const match = src.match(/export const maxDuration = (\d+)/)
      expect(match).not.toBeNull()
      // An on-time submit is received by deadline+grace and killed by
      // receipt+maxDuration; the sweep only fires after
      // deadline+grace+safety, so safety must exceed maxDuration.
      expect(ATTEMPT_EXPIRY_SAFETY_MS).toBeGreaterThan(Number(match![1]) * 1000)
    }
  })
})
