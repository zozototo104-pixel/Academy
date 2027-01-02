import { campusBoundActorMatches, type CampusBoundScope } from './campus-read-binding'
import { accessUser } from '@/lib/campus-access'
import { shouldRequireEmailVerification } from '@/lib/email-verification'
import { db } from '@/lib/db'

type SupportCounts = {
  new: number; inProgress: number; contacted: number; closed: number; other: number; writtenReplies: number
}
type SupportFacts = { requests: SupportCounts; complaints: SupportCounts }
export type CampusSupportRead = { status: 'ok'; facts: SupportFacts } | { status: 'not_accessible' } | { status: 'unavailable' }
const emptyCounts = (): SupportCounts => ({
  new: 0, inProgress: 0, contacted: 0, closed: 0, other: 0, writtenReplies: 0,
})

/** The support desk reads the same account-owned campus tickets as the hub.
 * No arbitrary actor, ticket ID or program is accepted. Even staff see only
 * their own requests here; the admin inbox uses a different authorized tool.
 */
export async function readCampusSupportFacts(boundScope?:CampusBoundScope,kind:'requests'|'complaints'|'all'='all'): Promise<CampusSupportRead> {
  try {
    const user = await accessUser()
    if (!user || user.status !== 'ACTIVE' || shouldRequireEmailVerification(user) ||
        (boundScope && (boundScope.kind!=='account'||!campusBoundActorMatches(boundScope,user)))) return { status: 'not_accessible' }
    // The hub records a complaint by prefixing the generated subject. Read
    // only the classification, statuses and counts in one database snapshot;
    // don't fetch the subject, request/reply text or any personal identifier.
    const rows = await db.$queryRaw<{ kind: keyof SupportFacts; status: string; total: number; replied: number }[]>`
      SELECT CASE WHEN t."subject" LIKE ${'شكوى · %'} THEN 'complaints' ELSE 'requests' END AS kind,
             t."status", COUNT(*)::int AS total, COUNT(r."ticketId")::int AS replied
      FROM "HumanHandoffRequest" t
      LEFT JOIN "CampusTicketReply" r ON r."ticketId" = t."id"
      WHERE t."requesterId" = ${user.id} AND t."source" = ${'CAMPUS'}
        AND (${kind} = 'all' OR CASE WHEN t."subject" LIKE ${'شكوى · %'} THEN 'complaints' ELSE 'requests' END = ${kind})
      GROUP BY 1, t."status"`
    const facts: SupportFacts = { requests: emptyCounts(), complaints: emptyCounts() }
    for (const row of rows) {
      const counts = facts[row.kind]
      const key = row.status === 'NEW' ? 'new'
        : row.status === 'IN_PROGRESS' ? 'inProgress'
        : row.status === 'CONTACTED' ? 'contacted'
        : row.status === 'CLOSED' ? 'closed' : 'other'
      counts[key] += row.total
      // A ticket may be marked CONTACTED manually without a written reply.
      counts.writtenReplies += row.replied
    }
    return { status: 'ok', facts }
  } catch {
    return { status: 'unavailable' }
  }
}
