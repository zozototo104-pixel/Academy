import type { Prisma } from '@prisma/client'
import type { EffectiveLectureStatus } from './lectures/student'

export const lecturesWithApplicableAttendance = {
  status: { notIn: ['CANCELLED', 'RESCHEDULED'] },
} satisfies Prisma.LectureSessionWhereInput

// Match deriveEffectiveStatus without fetching or exposing individual sessions.
// Finishing the time window is not proof a meeting actually took place.
export async function countOverviewLectures(
  tx: Pick<Prisma.TransactionClient, 'lectureSession'>, series: Prisma.LectureSeriesWhereInput, now: Date,
): Promise<Partial<Record<EffectiveLectureStatus, number>>> {
  const ordinary = { series, ...lecturesWithApplicableAttendance }
  const filters: ReadonlyArray<readonly [EffectiveLectureStatus, Prisma.LectureSessionWhereInput]> = [
    ['CANCELLED', { series, status: 'CANCELLED' }],
    ['RESCHEDULED', { series, status: 'RESCHEDULED' }],
    ['SCHEDULED', { ...ordinary, startsAt: { gt: now } }],
    ['LIVE', { ...ordinary, startsAt: { lte: now }, endsAt: { gte: now } }],
    ['ENDED', { ...ordinary, startsAt: { lte: now }, endsAt: { lt: now } }],
  ]
  const totals = await Promise.all(filters.map(async ([status, where]) =>
    [status, await tx.lectureSession.count({ where })] as const))
  return Object.fromEntries(totals.filter(([, count]) => count > 0))
}
