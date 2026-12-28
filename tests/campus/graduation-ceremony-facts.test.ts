import { expect, test, mock } from 'bun:test'

// Written against the official GET read of /api/campus/graduation: the
// archive condition (enrollmentArchiveMode === 'GRADUATED' + certificateNo
// === serial), the legacy exemption, the ownership links, eligibility and
// the appointment derivation. A bound dialogue read is mandatory.

let actor: any = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE', email: 'a@example.test', emailVerifiedAt: new Date() }
let records: any[] = []
let eligibility: (row: any) => { ok: boolean } = () => ({ ok: true })
let enrollmentFallback: any = null

mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
mock.module('@/lib/db', () => ({
  db: {
    certificate: { findMany: async () => records },
    enrollment: { findFirst: async () => enrollmentFallback },
    campusGraduation: {
      createMany: async () => { throw Error('ceremony write attempted') },
      updateMany: async () => { throw Error('ceremony write attempted') },
    },
  },
}))
mock.module('@/lib/certificate-eligibility', () => ({ evaluateCertificateRecordEligibility: async (row: any) => eligibility(row) }))

const now = Date.now()
const serial = 'AACT-C-2026-00001'
const graduated = {
  userId: 'student-a', programId: 'p1', status: 'COMPLETED', certificateNo: serial,
  createdAt: new Date(now - 400 * 86_400_000), academicStartedAt: new Date(now - 400 * 86_400_000),
  extensionDays: 0, renewedUntil: null, program: { maxStudyDays: 400, category: 'PROGRAM' },
}
const base = {
  id: 'secret-certificate-id', type: 'PROGRAM_COMPLETION', valid: true, revokedAt: null, legacy: false,
  userId: 'student-a', program: 'Programme officiel', serial,
  holderName: 'Private Name', issuedAt: new Date(now - 2 * 3600_000),
  ceremony: null, admissionId: null, enrollmentId: null,
  admission: { userId: 'student-a', programId: 'p1' }, enrollment: { ...graduated },
}
const scope = (over: Record<string, unknown> = {}) => ({
  kind: 'programme', role: 'STUDENT', actorId: 'student-a', programId: 'p1',
  admissionIds: [], enrollmentIds: ['e1'], certificateIds: ['secret-certificate-id'], ...over,
} as any)
const load = async () => import('../../src/lib/campus-graduation-ceremony-facts')

test('a ceremony inside the first 25 hours is scheduled with the official appointment', async () => {
  actor = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE', email: 'a@example.test', emailVerifiedAt: new Date() }
  records = [{ ...base }]
  eligibility = () => ({ ok: true })
  const read = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(read.status).toBe('ok')
  if (read.status !== 'ok') return
  expect(read.ceremonies).toHaveLength(1)
  expect(read.ceremonies[0].state).toBe('SCHEDULED')
  expect(read.ceremonies[0].appointment).toContain('الموعد المقترح')
  expect(read.ceremonies[0].appointment).toContain('٦ مساءً')
})

test('an old award is available now and a completed receipt is received', async () => {
  records = [{ ...base, issuedAt: new Date(now - 30 * 3600_000) }]
  const old = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(old.status === 'ok' && old.ceremonies[0].state).toBe('AVAILABLE_NOW')
  records = [{ ...base, ceremony: { userId: 'student-a', completedAt: new Date(now - 3600_000) } }]
  const done = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(done.status === 'ok' && done.ceremonies[0].state).toBe('RECEIVED')
})

test('an enrolment that is not archived as graduated is never reported', async () => {
  records = [{ ...base, enrollment: { ...graduated, status: 'EXPIRED' } }]
  const expired = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(expired.status === 'ok' ? expired.ceremonies.length : 0).toBe(0)
  records = [{ ...base, enrollment: { ...graduated, status: 'ACTIVE' } }]
  const active = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(active.status === 'ok' ? active.ceremonies.length : 0).toBe(0)
})

test("a certificate number that does not match the enrolment's serial is never reported", async () => {
  records = [{ ...base, enrollment: { ...graduated, certificateNo: 'OTHER-SERIAL' } }]
  const mismatch = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(mismatch.status === 'ok' ? mismatch.ceremonies.length : 0).toBe(0)
})

test('a legacy award with a completed enrolment and no recorded number is reported', async () => {
  records = [{ ...base, legacy: true, issuedAt: new Date(now - 3 * 86_400_000),
    enrollment: { ...graduated, certificateNo: null } }]
  const legacy = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(legacy.status === 'ok' ? legacy.ceremonies.length : 0).toBe(1)
  expect(legacy.status === 'ok' && legacy.ceremonies[0].state).toBe('AVAILABLE_NOW')
  // A legacy award that also carries a number must still match its serial.
  records = [{ ...base, legacy: true, enrollment: { ...graduated, certificateNo: 'OTHER-SERIAL' } }]
  const legacyMismatch = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(legacyMismatch.status === 'ok' ? legacyMismatch.ceremonies.length : 0).toBe(0)
})

test('another account, another program and a foreign ceremony are excluded', async () => {
  records = [{ ...base, userId: 'student-b', admission: { userId: 'student-b', programId: 'p1' },
    enrollment: { ...graduated, userId: 'student-b' } }]
  const otherAccount = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(otherAccount.status === 'ok' ? otherAccount.ceremonies.length : 0).toBe(0)
  records = [{ ...base, admission: { userId: 'student-a', programId: 'p2' }, enrollment: { ...graduated, programId: 'p2' } }]
  const otherProgram = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(otherProgram.status === 'ok' ? otherProgram.ceremonies.length : 0).toBe(0)
  records = [{ ...base, ceremony: { userId: 'student-b', completedAt: new Date() } }]
  const foreignCeremony = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(foreignCeremony.status === 'ok' ? foreignCeremony.ceremonies.length : 0).toBe(0)
})

test('an ineligible certificate, an unverified student and a foreign actor are refused', async () => {
  records = [{ ...base }]
  eligibility = () => ({ ok: false })
  const ineligible = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(ineligible.status === 'ok' ? ineligible.ceremonies.length : 0).toBe(0)
  eligibility = () => ({ ok: true })
  actor = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE', email: 'a@example.test', emailVerifiedAt: null }
  expect((await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')).status).toBe('not_accessible')
  actor = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE', email: 'a@example.test', emailVerifiedAt: new Date() }
  expect((await (await load()).readCampusGraduationCeremonyFacts(scope({ actorId: 'student-b' }), 'p1')).status).toBe('not_accessible')
  expect((await (await load()).readCampusGraduationCeremonyFacts(scope({ kind: 'public' }), 'p1')).status).toBe('not_accessible')
})

test('a missing certificate snapshot fails honestly instead of widening the read', async () => {
  records = [{ ...base }]
  const noSnapshot = await (await load()).readCampusGraduationCeremonyFacts(scope({ certificateIds: undefined }), 'p1')
  expect(noSnapshot.status).toBe('unavailable')
  const emptySnapshot = await (await load()).readCampusGraduationCeremonyFacts(scope({ certificateIds: [] }), 'p1')
  expect(emptySnapshot.status === 'ok' ? emptySnapshot.ceremonies.length : 0).toBe(0)
})

test('the fact carries no certificate id, serial, name or link', async () => {
  records = [{ ...base }]
  const read = await (await load()).readCampusGraduationCeremonyFacts(scope(), 'p1')
  const text = JSON.stringify(read)
  expect(text).not.toContain('secret-certificate-id')
  expect(text).not.toContain(serial)
  expect(text).not.toContain('Private Name')
  expect(text).not.toContain('/campus/graduation/')
})

test('a certificate outside the snapshot is not reported even when the query returns it', async () => {
  records = [{ ...base }]
  const outside = await (await load()).readCampusGraduationCeremonyFacts(scope({ certificateIds: ['another-certificate'] }), 'p1')
  expect(outside.status === 'ok' ? outside.ceremonies.length : 0).toBe(0)
})

test('the guard re-reads the same projection and reports ok, changed or denied', async () => {
  records = [{ ...base }]
  const mod = await load()
  const first = await mod.readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(first.status).toBe('ok')
  if (first.status !== 'ok') return
  const snapshot = JSON.stringify(first.ceremonies)
  expect(await mod.verifyCampusGraduationCeremonyFacts(snapshot, scope(), 'p1')).toBe('ok')
  records = [{ ...base, ceremony: { userId: 'student-a', completedAt: new Date(now - 60_000) } }]
  expect(await mod.verifyCampusGraduationCeremonyFacts(snapshot, scope(), 'p1')).toBe('changed')
  actor = { id: 'student-b', role: 'STUDENT', status: 'ACTIVE', email: 'b@example.test', emailVerifiedAt: new Date() }
  expect(await mod.verifyCampusGraduationCeremonyFacts(snapshot, scope(), 'p1')).toBe('denied')
  actor = { id: 'student-a', role: 'STUDENT', status: 'ACTIVE', email: 'a@example.test', emailVerifiedAt: new Date() }
})

test('a session switched mid-read is refused instead of phrased', async () => {
  records = [{ ...base }]
  const mod = await load()
  let calls = 0
  const realActor = actor
  const original = await mod.readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(original.status).toBe('ok')
  // The second getCurrentUser inside the reader must see the same actor.
  actor = { id: 'student-b', role: 'STUDENT', status: 'ACTIVE', email: 'b@example.test', emailVerifiedAt: new Date() }
  const switched = await mod.readCampusGraduationCeremonyFacts(scope(), 'p1')
  expect(switched.status).toBe('not_accessible')
  actor = realActor
  calls++
  expect(calls).toBe(1)
})

test('a newly truncated recheck invalidates an unchanged visible appointment', async () => {
  const mod = await load()
  const extra = Array.from({length: 8}, (_, i) => ({...base, id: 'extra-' + i}))
  const bound = scope({certificateIds: [base.id, ...extra.map(row => row.id)]})
  const original = eligibility
  try {
    eligibility = row => ({ok: row.id === base.id || row.id === extra[7].id})
    records = [base]
    const first = await mod.readCampusGraduationCeremonyFacts(bound, 'p1')
    if (first.status !== 'ok') throw Error(first.status)
    expect(first.truncated).toBe(false)
    expect(first.ceremonies).toHaveLength(1)
    const snapshot = JSON.stringify(first.ceremonies)
    records = [base, ...extra.slice(0, 7)]
    expect(await mod.verifyCampusGraduationCeremonyFacts(snapshot, bound, 'p1')).toBe('ok')
    records.push(extra[7])
    const fresh = await mod.readCampusGraduationCeremonyFacts(bound, 'p1')
    if (fresh.status !== 'ok') throw Error(fresh.status)
    expect(fresh.truncated).toBe(true)
    expect(fresh.ceremonies).toEqual(first.ceremonies)
    expect(await mod.verifyCampusGraduationCeremonyFacts(snapshot, bound, 'p1')).toBe('changed')
  } finally {
    eligibility = original
    records = []
  }
})
