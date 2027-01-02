// Comprehensive exam attempt — deadline receipt time under delayed
// server reads and a concurrent reopen/submit race.
//
// Companion to comprehensive-exam-phase2-attempt-routes.test.ts,
// which proves the exact boundaries (deadline, grace end, grace
// end + 1ms) with instant reads. This file proves the same receipt
// stamp still decides when the invitation/attempt reads themselves
// finish after the grace end, that a reopen racing the submission
// inside the grace neither shows questions nor cancels the stored
// submission, and that grading/qualification/notification side
// effects happen exactly once. Real handler + lib code; only the
// DB (with artificial read delays) and the mail/WhatsApp transports
// are faked. PostgreSQL row-lock/Serializable behaviour is NOT
// proven here: the fake transaction is a passthrough and its
// updateMany claim is atomic only because JavaScript is
// single-threaded.
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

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
let auditRows: any[] = []
let serialSeq = 41
let seq = 0
let invitationReadDelayMs = 0
let attemptReadDelayMs = 0
let emailsSent = 0
let whatsappsSent = 0

const fakeDb: any = {
  $transaction: async (work: (tx: any) => Promise<any>) => work(fakeDb),
  $queryRaw: async () => [{ value: ++serialSeq }],
  program: {
    findUnique: async ({ where }: any) => programs.find((p) => p.id === where?.id) || null,
  },
  comprehensiveExam: {
    findUnique: async ({ where }: any) => exams.find((e) => e.id === where?.id) || null,
  },
  comprehensiveExamQuestion: {
    findMany: async ({ where, select }: any = {}) => {
      const rows = questions
        .filter((q) => (!where?.examId || q.examId === where.examId) && (!where?.status || q.status === where.status))
        .sort((a, b) => a.order - b.order)
      if (!select) return rows
      return rows.map((q: any) => {
        const out: any = {}
        for (const key of Object.keys(select)) if (select[key]) out[key] = q[key]
        return out
      })
    },
  },
  comprehensiveExamInvitation: {
    findUnique: async ({ where, include }: any) => {
      if (invitationReadDelayMs) await Bun.sleep(invitationReadDelayMs)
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
      Object.assign(row, data, { updatedAt: new Date() })
      return { count: 1 }
    },
  },
  comprehensiveExamAttempt: {
    findUnique: async ({ where }: any) => {
      if (attemptReadDelayMs) await Bun.sleep(attemptReadDelayMs)
      return attempts.find((a) => a.invitationId === where?.invitationId) || null
    },
    findFirst: async ({ where }: any = {}) =>
      attempts.find(
        (a) =>
          (!where?.candidateId || a.candidateId === where.candidateId) &&
          (!where?.status || a.status === where.status) &&
          (where?.passed === undefined || a.passed === where.passed),
      ) || null,
    create: async ({ data }: any) => {
      const row = { id: data.id || `att-${++seq}`, score: null, passed: null, submittedAt: null, durationUsedMin: null, createdAt: new Date(), updatedAt: new Date(), ...data }
      attempts.push(row)
      return row
    },
    updateMany: async ({ where, data }: any) => {
      const row = attempts.find((a) => a.id === where?.id && (!where.status || a.status === where.status))
      if (!row) return { count: 0 }
      Object.assign(row, data, { updatedAt: new Date() })
      return { count: 1 }
    },
  },
  comprehensiveExamAnswer: {
    deleteMany: async ({ where }: any) => {
      const before = answers.length
      answers = answers.filter((a) => a.attemptId !== where?.attemptId)
      return { count: before - answers.length }
    },
    createMany: async ({ data }: any) => {
      for (const row of data) answers.push({ id: `ans-${++seq}`, ...row })
      return { count: data.length }
    },
  },
  comprehensiveExamCandidate: {
    findFirst: async ({ where }: any = {}) =>
      candidates.find(
        (c) =>
          (!where?.examId || c.examId === where.examId) &&
          (!where?.nationalId || c.nationalId === where.nationalId) &&
          (!where?.status?.not || c.status !== where.status.not) &&
          (!where?.id?.not || c.id !== where.id.not),
      ) || null,
  },
  certificate: {
    findFirst: async ({ where }: any = {}) => {
      const rows = certificates.filter((c) => {
        if (where?.enrollment?.programId && c.programId !== where.enrollment.programId) return false
        if (where?.user?.email && c.userEmail !== where.user.email) return false
        if (where?.type && c.type !== where.type) return false
        if (where?.enrollmentId && c.enrollmentId !== where.enrollmentId) return false
        if (where?.comprehensiveExamId && c.comprehensiveExamId !== where.comprehensiveExamId) return false
        if (Array.isArray(where?.OR)) {
          const ok = where.OR.some((cond: any) => (cond.legacy === true && c.legacy === true) || (cond.type && c.type === cond.type))
          if (!ok) return false
        }
        if (where?.comprehensiveExam) {
          const ce = where.comprehensiveExam
          if (ce.specializationProgramId !== undefined && c.specializationProgramId !== ce.specializationProgramId) return false
          if (ce.programId !== undefined && c.examProgramId !== ce.programId) return false
        }
        return true
      })
      return rows[0] || null
    },
    create: async ({ data }: any) => {
      const row = { id: `cert-${++seq}`, userEmail: users.find((u) => u.id === data.userId)?.email || data.userEmail || null, ...data }
      certificates.push(row)
      return row
    },
  },
  user: {
    findUnique: async ({ where }: any = {}) =>
      users.find((u) => (where?.id ? u.id === where.id : u.email === where?.email)) || null,
    create: async ({ data }: any) => {
      const row = { id: `user-${++seq}`, country: null, ...data }
      users.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = users.find((u) => u.id === where?.id)
      Object.assign(row, data)
      return row
    },
  },
  enrollment: {
    upsert: async ({ create, update }: any) => {
      const row = { id: `enr-${++seq}`, ...create, ...update }
      enrollments.push(row)
      return row
    },
    update: async ({ where, data }: any) => {
      const row = enrollments.find((e) => e.id === where?.id)
      Object.assign(row, data)
      return row
    },
  },
  auditLog: {
    create: async ({ data }: any) => {
      const row = { id: `audit-${++seq}`, ...data }
      auditRows.push(row)
      return row
    },
  },
}

mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/mailer', () => ({
  emailTemplate: () => '',
  sendEmailDetailed: async () => {
    emailsSent++
    return 'SENT'
  },
}))
mock.module('@/lib/whatsapp-cloud', () => ({
  sendOfficialWhatsAppTemplate: async () => {
    whatsappsSent++
    return { ok: true }
  },
}))
mock.module('@/lib/storage', () => ({ storeFileBuffer: async () => ({ key: 'k', mimeType: 'image/png', size: 1 }) }))

const lib = await import('../../src/lib/comprehensive-exam-phase2')
const handler = await import('../../src/app/api/comprehensive-exams/attempt/handler')
const attemptRoute = await import('../../src/app/api/comprehensive-exams/attempt/route')

const T0 = 1_700_000_000_000
const DEADLINE = T0 + 120 * 60_000
const GRACE_END = DEADLINE + 15_000

function reset() {
  programs = [
    { id: 'prog-1', titleAr: 'برنامج المعادلة', titleEn: 'Equivalency Program', slug: 'training-certificates-equivalency', category: 'SERVICE' },
    { id: 'spec-1', titleAr: 'دكتوراه في إدارة الأعمال', titleEn: 'PhD in Business Administration', category: 'DOCTORATE' },
  ]
  exams = [{ id: 'exam-1', programId: 'prog-1', specializationProgramId: 'spec-1', title: 'الامتحان الشامل', status: 'READY', durationMin: 120, passScore: 60 }]
  questions = [
    { id: 'q1', examId: 'exam-1', order: 0, type: 'MCQ', text: 'س1', options: JSON.stringify(['أ', 'ب', 'ج', 'د']), correctAnswer: '1', status: 'APPROVED' },
    { id: 'q2', examId: 'exam-1', order: 1, type: 'TF', text: 'س2', options: JSON.stringify(['صح', 'خطأ']), correctAnswer: '0', status: 'APPROVED' },
    { id: 'q3', examId: 'exam-1', order: 2, type: 'MCQ', text: 'س3', options: JSON.stringify(['أ', 'ب', 'ج']), correctAnswer: '2', status: 'APPROVED' },
  ]
  candidates = [
    { id: 'cand-1', examId: 'exam-1', userId: 'user-1', fullName: 'أحمد محمد', nationalId: '123456789', email: 'a@b.com', phone: '0599123456', status: 'APPROVED', reviewedById: 'admin-1' },
  ]
  invitations = [
    { id: 'inv-1', candidateId: 'cand-1', token: 'tok-valid-1', expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), status: 'PENDING', createdAt: new Date(), updatedAt: new Date() },
  ]
  attempts = []
  answers = []
  certificates = []
  users = [{ id: 'user-1', email: 'a@b.com', name: 'أحمد محمد', role: 'STUDENT', status: 'ACTIVE', country: null, phone: null }]
  enrollments = []
  auditRows = []
  serialSeq = 41
  seq = 0
  invitationReadDelayMs = 0
  attemptReadDelayMs = 0
  emailsSent = 0
  whatsappsSent = 0
}

function getReq(token: string) {
  return new NextRequest(`http://localhost/api/comprehensive-exams/attempt?token=${encodeURIComponent(token)}`)
}

function postReq(body: any) {
  return new NextRequest('http://localhost/api/comprehensive-exams/attempt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function correctAnswersForAttempt() {
  const att = attempts[0]
  const snapshot = lib.parseComprehensiveAttemptSnapshot(att.questionSnapshot)
  const display = lib.buildComprehensiveAttemptDisplay(att.id, snapshot)
  return snapshot.map((sq: any) => {
    const dq = display.find((d: any) => d.questionId === sq.questionId)!
    return { questionId: sq.questionId, selectedOption: dq.displayOptions.indexOf(sq.options[Number(sq.correctAnswer)]) }
  })
}

async function startAtT0() {
  await attemptRoute.GET(getReq('tok-valid-1'))
  attempts[0].startedAt = new Date(T0)
}

beforeEach(() => reset())

describe('attempt deadline — delayed server reads keep the receipt stamp', () => {
  test('receipt 1ms before grace end grades even when invitation/attempt reads finish late', async () => {
    await startAtT0()
    invitationReadDelayMs = 40
    attemptReadDelayMs = 40
    const res = await handler.submitAttempt(
      postReq({ token: 'tok-valid-1', answers: correctAnswersForAttempt() }),
      GRACE_END - 1,
    )
    expect(res.status).toBe(200)
    expect((await res.json()).score).toBe(100)
    // Stored submission is the receipt time, not read-completion time.
    expect(attempts[0].status).toBe('GRADED')
    expect(new Date(attempts[0].submittedAt).getTime()).toBe(GRACE_END - 1)
    expect(answers).toHaveLength(3)
    expect(certificates).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(emailsSent).toBe(0)
    expect(whatsappsSent).toBe(0)
  })

  test('receipt 1ms after grace end is 410 even when reads are delayed, state untouched', async () => {
    await startAtT0()
    invitationReadDelayMs = 40
    attemptReadDelayMs = 40
    const res = await handler.submitAttempt(
      postReq({ token: 'tok-valid-1', answers: correctAnswersForAttempt() }),
      GRACE_END + 1,
    )
    expect(res.status).toBe(410)
    expect((await res.json()).code).toBe('ATTEMPT_EXPIRED')
    expect(attempts[0].status).toBe('STARTED')
    expect(attempts[0].submittedAt).toBeNull()
    expect(answers).toHaveLength(0)
    expect(certificates).toHaveLength(0)
    expect(auditRows).toHaveLength(0)
  })
})

describe('attempt deadline — concurrent reopen vs submit inside the grace', () => {
  test('reopen racing the submission shows no questions and never cancels the stored grade', async () => {
    await startAtT0()
    attemptReadDelayMs = 30
    const [reopen, submit] = await Promise.all([
      handler.openAttempt(getReq('tok-valid-1'), DEADLINE + 1),
      handler.submitAttempt(postReq({ token: 'tok-valid-1', answers: correctAnswersForAttempt() }), DEADLINE + 1),
    ])
    // The reopen either sees STARTED past the deadline (410) or the
    // finished grade — never the questions again.
    const reopenData = await reopen.json()
    expect(reopenData.questions).toBeUndefined()
    expect([410, 200]).toContain(reopen.status)
    if (reopen.status === 200) expect(reopenData.status).toBe('GRADED')

    expect(submit.status).toBe(200)
    expect(attempts[0].status).toBe('GRADED')
    expect(attempts[0].score).toBe(100)
    expect(answers).toHaveLength(3)
    expect(certificates).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(emailsSent).toBe(0)
    expect(whatsappsSent).toBe(0)
  })

  test('parallel submits inside the grace grade, qualify and audit exactly once', async () => {
    await startAtT0()
    attemptReadDelayMs = 30
    const payload = { token: 'tok-valid-1', answers: correctAnswersForAttempt() }
    const responses = await Promise.all([
      handler.submitAttempt(postReq(payload), GRACE_END),
      handler.submitAttempt(postReq(payload), GRACE_END),
    ])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    expect(attempts[0].status).toBe('GRADED')
    expect(new Date(attempts[0].submittedAt).getTime()).toBe(GRACE_END)
    expect(answers).toHaveLength(3)
    expect(certificates).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(emailsSent).toBe(0)
    expect(whatsappsSent).toBe(0)
  })

  test('a later submit with different answers cannot re-grade or re-notify', async () => {
    await startAtT0()
    const first = await handler.submitAttempt(
      postReq({ token: 'tok-valid-1', answers: correctAnswersForAttempt() }),
      DEADLINE + 1_000,
    )
    expect(first.status).toBe(200)
    const storedAnswers = answers.map((a) => ({ ...a }))

    const wrong = correctAnswersForAttempt().map((a: any) => ({ ...a, selectedOption: (a.selectedOption + 1) % 2 }))
    const second = await handler.submitAttempt(postReq({ token: 'tok-valid-1', answers: wrong }), DEADLINE + 2_000)
    expect(second.status).toBe(409)
    expect((await second.json()).code).toBe('ALREADY_SUBMITTED')
    expect(attempts[0].score).toBe(100)
    expect(new Date(attempts[0].submittedAt).getTime()).toBe(DEADLINE + 1_000)
    expect(answers).toEqual(storedAnswers)
    expect(certificates).toHaveLength(1)
    expect(auditRows).toHaveLength(1)
    expect(emailsSent).toBe(0)
    expect(whatsappsSent).toBe(0)
  })

  test('result inquiry after the grace end returns the stored grade, not 410', async () => {
    await startAtT0()
    await handler.submitAttempt(postReq({ token: 'tok-valid-1', answers: correctAnswersForAttempt() }), GRACE_END)
    const res = await handler.openAttempt(getReq('tok-valid-1'), GRACE_END + 10_000)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.status).toBe('GRADED')
    expect(data.score).toBe(100)
    expect(data.certificateSerial).toMatch(/^AACT-C-/)
    expect(data.questions).toBeUndefined()
  })
})
