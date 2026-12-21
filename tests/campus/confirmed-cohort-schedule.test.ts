import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { answerCampusQuestion } from '../../src/lib/campus-talk'

const source = readFileSync('src/lib/campus-context.ts', 'utf8')
const begin = source.indexOf('async function modeCards(')
const end = source.indexOf('async function readPersonalMeetingSchedule(')
const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source.slice(begin, end))

const offer = { desk: 'admissions-officer', programId: 'p1', title: 'برنامج تجريبي', detail: '', label: 'فتح طلب الالتحاق', href: '/apply' }
const start = new Date('2027-01-15T12:00:00Z')
const planned = new Date('2027-02-28T12:00:00Z')
const plan = { revision: 2, deferredEnrollmentEnabled: true }
const row = { programId: 'p1', title: 'دفعة تجريبية', status: 'SCHEDULE_APPROVED', activatedAt: null,
  planRevision: 2, plan, scheduledStartAt: start, plannedStartAt: planned, minimumStudents: 3, maximumStudents: 10,
  _count: { waitingRegistrations: 4, members: 0 } }

function build(record: object | null) {
  return new Function('db', js + '\nreturn modeCards')({
    learningCohort: { findMany: async () => record ? [record] : [] },
  }) as (offers: typeof offer[], ownCohorts?: Map<string, Date | null>) => Promise<(typeof offer)[]>
}

test('a draft, recommendation, superseded plan or started cohort never becomes a confirmed admissions date', async () => {
  for (const record of [
    { ...row, status: 'COLLECTING', scheduledStartAt: null },
    { ...row, status: 'RECOMMENDED' },
    { ...row, planRevision: 1 },
    { ...row, activatedAt: start },
  ]) {
    const [card] = await build(record)([offer])
    expect(card.detail).not.toMatch(/موعد الدفعة /)
  }
  const [approved] = await build(row)([offer])
  expect(approved.detail).toContain('موعد الدفعة ')
  expect(approved.detail).not.toContain('المقاعد المتبقية')
  const [collecting] = await build({ ...row, status: 'COLLECTING', scheduledStartAt: null })([offer])
  expect(collecting.detail).toContain('المقاعد المتبقية في دفعة التجميع 6 من 10')
})

test('public schedule cannot impersonate the awaiting student’s own cohort', async () => {
  const query = { desk: 'admissions-officer' as const, programId: 'p1', question: 'متى موعد إطلاق الدفعة؟' }
  const programs = [{ id: 'p1', title: offer.title, supervisor: null, state: 'waiting' as const, applicantOnly: true, studyMode: 'HUMAN_LECTURER' }]
  const unrelated = await build(row)([offer], new Map([['p1', null]]))
  expect(answerCampusQuestion(query, { name: 'طالب تجريبي', programs, cards: [...unrelated, { ...offer, label: 'تتبّع الطلب' }] })?.answer).toContain('لا يظهر عندي موعد مؤكد')
  const own = await build(row)([offer], new Map([['p1', planned]]))
  const rendered = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeZone: 'Asia/Gaza' }).format(planned)
  expect(answerCampusQuestion(query, { name: 'طالب تجريبي', programs, cards: [...own, { ...offer, label: 'تتبّع الطلب' }] })?.answer).toContain(rendered)
})

test('an owned reservation must also have a current plan and an active assigned supervisor', () => {
  const read = new Function(js + '\nreturn confirmedWaitingStart')
    () as (waiting: unknown, programId: string) => Date | null
  const waitingPlan = { revision: 2, status: 'APPROVED', teachingMode: 'HUMAN_LED', program: { active: true },
    supervisor: { role: 'SUPERVISOR', status: 'ACTIVE' } }
  expect(read({ plan: waitingPlan, cohort: row }, 'p1')).toEqual(start)
  expect(read({ plan: waitingPlan, cohort: row }, 'p2')).toBeNull()
  expect(read({ plan: waitingPlan, cohort: { ...row, status: 'CANCELLED' } }, 'p1')).toBeNull()
  expect(read({ plan: { ...waitingPlan, revision: 3 }, cohort: row }, 'p1')).toBeNull()
  expect(read({ plan: { ...waitingPlan, supervisor: { ...waitingPlan.supervisor, status: 'SUSPENDED' } }, cohort: row }, 'p1')).toBeNull()
  expect(read({ plan: waitingPlan, cohort: { ...row, scheduledStartAt: null } }, 'p1')).toBeNull()
})
