import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { enrollmentBoundExamConversation,makeCampusExamListSnapshot } from '../../src/lib/campus-exam-conversation'
import type { StudentExamFact } from '../../src/lib/student-exam-summary'

const session = { actorId: 'student-a', sessionId: 'auth-a' }
const conversationId='chat-a'
const scope = { ...session, conversationId: enrollmentBoundExamConversation(conversationId,'enrollment-a'), programId: 'program-a', desk: 'exams-appeals' }
const fact = (examId: string, fields: Partial<StudentExamFact> = {}): StudentExamFact => ({
  examId, kind: 'UNIT', unitId: 'unit-'+examId, programId: scope.programId, title: 'Synthetic '+examId,
  semester: 1, attempts: { remaining: 1, completed: 1, maximum: 2 }, gradeReviewPending: false,
  status: 'BLOCKED', blockedBy: 'UNIT_WINDOW_ENDED', actionHint: 'appeal', ...fields,
})
const a = fact('A'), b = fact('B'), c = fact('C')
const body = { conversationId, desk: scope.desk, programId: scope.programId,
  ordinal: 2, examReference: '79d43472-79cb-428a-afe4-3fd65c10c01a' }
let actor: typeof session | null, facts: StudentExamFact[], currentStatus: 'ok'|'unavailable'|'not_accessible'
let replacement=false
let pending: boolean, loadedScope: unknown, lookup: unknown, factReads: number, enrollment: boolean, readFails: boolean
beforeEach(() => {
  actor = session
  facts = [c,a,b]
  currentStatus = 'ok'
  pending = false
  replacement=false
  loadedScope = undefined
  lookup = undefined
  factReads = 0
  enrollment = true
  readFails = false
})
mock.module('@/lib/auth', () => ({ getVerifiedStudentCampusSession: async () => actor }))
mock.module('@/lib/db', () => ({ db: {
  enrollment: { findUnique: async () => enrollment ? { id: replacement?'enrollment-new':'enrollment-a' } : null },
  reopenAppeal: { findFirst: async ({ where }: { where: unknown }) => {
    lookup = where
    if (readFails) throw Error('synthetic read failure')
    return pending ? { id: 'pending-a' } : null
  } },
} }))
mock.module('@/lib/campus-context', () => ({ readCampusExamFacts: async () => { factReads++; return { status: currentStatus,facts } } }))
mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
mock.module('@/lib/campus-exam-reference-store', () => ({ loadCampusExamReference: async (_: unknown, incoming: unknown, handle: string) => {
  loadedScope = incoming
  return handle === body.examReference ? makeCampusExamListSnapshot(scope,[b,a,c]) : null
} }))
const route = await import('../../src/app/api/campus/exam-appeal-review/route')

function post(overrides: Record<string, unknown> = {}, site = 'same-origin') {
  return route.POST(new NextRequest('http://localhost/api/campus/exam-appeal-review', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': site },
    body: JSON.stringify({ ...body,...overrides }),
  }))
}

test('review reads the same exam from the displayed list; the live record supplies only the official form target', async () => {
  const res = await post({desk:'faculty-exams'})
  expect(loadedScope).toEqual(scope)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(await res.json()).toEqual({ ok:true, review:{ title:a.title,programId:a.programId,unitId:a.unitId,semester:a.semester } })
  expect(lookup).toEqual({ enrollmentId:'enrollment-a', userId:session.actorId, programId:a.programId,
    unitId:a.unitId, semester:a.semester, status:'PENDING' })
})

test('no session, cross-site input or a caller-supplied exam target cannot reach the academic reader', async () => {
  expect((await post({},'cross-site')).status).toBe(400)
  expect((await post({unitId:'another-unit'})).status).toBe(400)
  actor = null
  expect((await post()).status).toBe(403)
  expect(factReads).toBe(0)
})

test('changed list or scope never falls back to another exam', async () => {
  for (const changed of [{ conversationId:'chat-b' },{programId:'other-program'},{ordinal:4},
    {examReference:'11111111-2222-4333-8444-555555555555'}]) {
    const res = await post(changed)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('TARGET_REFRESH_REQUIRED')
  }
  replacement=true
  expect((await post()).status).toBe(409)
  replacement=false
  facts = [b,c]
  expect((await post()).status).toBe(409)
  expect(lookup).toBeUndefined()
})

test('an opened unit, lost enrollment, pending request and read failure never offer a new form', async () => {
  facts = [{...a,status:'AVAILABLE',actionHint:'start'},b,c]
  expect((await (await post()).json()).code).toBe('NOT_ELIGIBLE')
  facts = [a,b,c]
  enrollment = false
  expect((await post()).status).toBe(403)
  enrollment = true
  pending = true
  expect((await (await post()).json()).code).toBe('APPEAL_ALREADY_PENDING')
  pending = false
  readFails = true
  expect((await post()).status).toBe(503)
  readFails = false
  currentStatus = 'unavailable'
  expect((await post()).status).toBe(503)
})
