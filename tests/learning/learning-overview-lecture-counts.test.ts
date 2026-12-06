import type { Prisma } from '@prisma/client'
import { expect, test } from 'bun:test'
import { countOverviewLectures, lecturesWithApplicableAttendance } from '../../src/lib/learning-overview-lecture-counts'
import { deriveEffectiveStatus } from '../../src/lib/lectures/student'

test('overview clock boundaries and overrides match the student lecture schedule', async () => {
  const now = new Date('2026-12-06T08:20:00.000Z')
  const past = new Date(now.getTime() - 1), future = new Date(now.getTime() + 1)
  const slot = (status: string, startsAt: Date, endsAt: Date) => ({ status, startsAt, endsAt })
  const rows = [
    slot('SCHEDULED', past, past), slot('SCHEDULED', past, now),
    slot('SCHEDULED', now, future), slot('SCHEDULED', future, future),
    slot('LIVE', past, past), slot('CANCELLED', past, future),
    slot('RESCHEDULED', past, past), slot('SCHEDULED', future, past),
  ]
  const series = { programId: 'program', cohortId: 'cohort' }
  const tx = { lectureSession: { count: async ({ where }: { where: Prisma.LectureSessionWhereInput }) => {
    expect(where.series).toEqual(series)
    const status = where.status
    const excluded: readonly string[] = typeof status === 'object' && status && Array.isArray(status.notIn) ? status.notIn : []
    const start = where.startsAt as { gt?: Date; lte?: Date } | undefined
    const end = where.endsAt as { lt?: Date; gte?: Date } | undefined
    return rows.filter(row =>
      (typeof status === 'string' ? row.status === status : !excluded.includes(row.status))
      && (!start?.gt || row.startsAt > start.gt) && (!start?.lte || row.startsAt <= start.lte)
      && (!end?.lt || row.endsAt < end.lt) && (!end?.gte || row.endsAt >= end.gte)).length
  } } } as unknown as Pick<Prisma.TransactionClient, 'lectureSession'>
  const expected: Record<string, number> = {}
  for (const row of rows) {
    const state = deriveEffectiveStatus(row, now)
    expected[state] = (expected[state] ?? 0) + 1
  }
  expect(await countOverviewLectures(tx, series, now)).toEqual(expected)
  expect(lecturesWithApplicableAttendance.status.notIn).toEqual(['CANCELLED', 'RESCHEDULED'])
})
