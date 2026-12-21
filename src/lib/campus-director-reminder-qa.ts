import type { Prisma } from '@prisma/client'
import { directorPreviewEnabled } from './campus-director-eligibility'
import { directorMayOwnCase, readDirectorCases } from './campus-director-read'
import { directorReminderDraft } from './campus-director-reminder-policy'

const LEAD_MS = 30 * 60_000

export function directorReminderQaIdentity(env: NodeJS.ProcessEnv) {
  if (!directorPreviewEnabled({ VERCEL_ENV: env.VERCEL_ENV, AACT_CAMPUS_DIRECTOR_QA: env.AACT_CAMPUS_DIRECTOR_QA }) ||
      env.AACT_CAMPUS_DIRECTOR_REMINDER_QA !== 'true' ||
      env.AACT_PREVIEW_DB_ISOLATED !== 'true') return null
  const identity = env.AACT_QA_DB_IDENTITY
  return identity && /^[a-z0-9-]+:br-[a-z0-9-]+:academy_campus_247_qa$/.test(identity) ? identity : null
}

// The caller wraps this job in one serializable transaction. Verify the
// database through that very transaction before loading any booking or owner.
export async function runDirectorReminderQa(
  tx: Prisma.TransactionClient,
  env: NodeJS.ProcessEnv,
  clock: () => Date = () => new Date(),
) {
  const expected = directorReminderQaIdentity(env)
  if (!expected) return null
  const [row] = await tx.$queryRaw<{ identity: string | null }[]>`
    SELECT current_setting('neon.project_id', true) || ':' ||
           current_setting('neon.branch_id', true) || ':' ||
           current_database() AS identity
  `
  if (row?.identity !== expected) return null

  const now = clock()
  const horizon = new Date(+now + LEAD_MS)
  // Each confirmed 20-minute slot is unique. Read one extra row to detect
  // unexpected data rather than silently starving part of a corrupt schedule.
  const bookings = await tx.campusDirectorBooking.findMany({
    where: { state: 'BOOKED', activeOwnerId: { not: null }, startsAt: { gt: now, lte: horizon } },
    select: {
      id: true, ownerId: true, activeOwnerId: true, state: true,
      startsAt: true, endsAt: true, caseId: true, caseType: true, caseDecidedAt: true,
    },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    take: 4,
  })
  if (bookings.length > 3) throw new Error('Director QA reminder slot limit')
  let created = 0
  for (const booking of bookings) {
    if (booking.ownerId !== booking.activeOwnerId) continue
    const owner = await tx.user.findUnique({
      where: { id: booking.ownerId },
      select: { id: true, role: true, status: true, email: true, emailVerifiedAt: true },
    })
    if (!owner || !directorMayOwnCase(owner)) continue
    const cases = await readDirectorCases(owner, tx)
    const reminder = directorReminderDraft(booking, owner.id, cases, clock())
    if (!reminder) continue
    const { deduplicationId, ...data } = reminder
    created += (await tx.notification.createMany({
      data: { ...data, id: deduplicationId, type: 'GENERAL' },
      skipDuplicates: true,
    })).count
  }
  return { created }
}
