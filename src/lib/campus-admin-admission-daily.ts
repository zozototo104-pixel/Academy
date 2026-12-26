import { db } from '@/lib/db'
import { isStudyAdmission } from '@/lib/admission-stats'
import { resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'
import { zonedTimeToUtc } from '@/lib/lectures/recurrence'

/** A calendar interval, not "the last 24h". DST changes in Gaza can
 * produce a shorter/longer day; use the next local midnight. */
export function campusGazaDayBounds(now = new Date()) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Gaza', dateStyle: 'short' }).format(now)
  const tomorrow = new Date(day + 'T00:00:00Z')
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  return {
    start: zonedTimeToUtc(day, '00:00', 'Asia/Gaza'),
    end: zonedTimeToUtc(tomorrow.toISOString().slice(0, 10), '00:00', 'Asia/Gaza'),
  }
}
export type CampusDailyAdmissionCounts = {
  submittedApplicationsToday: number
  submittedAdmissionsToday: number
  submittedServicesToday: number
  resubmittedDocumentsToday: number
  admissionsReviewReadyAfterFeeToday: number
}
type DayBounds = ReturnType<typeof campusGazaDayBounds>
function checkedCount(value: bigint | number | undefined): number {
  const count = Number(value)
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('INVALID_DAILY_ADMISSION_COUNT')
  return count
}

/** Prisma stores UTC timestamps without timezone; compare raw SQL
 * Date parameters as UTC timestamp explicitly even in a non-UTC session.
 * Submission is the first audited SUBMIT event for an existing request,
 * not row creation, document replacement, or fee payment. A retry today
 * of a submission already recorded yesterday does not enter today's count. */
export async function readSubmittedApplicationDay({ start, end }: DayBounds) {
  const rows = await db.$queryRaw<Array<{ studies: bigint; services: bigint }>>`
    WITH today AS (
      SELECT DISTINCT ON (a."entityId") a."entityId", a.action
      FROM "AuditLog" a
      INNER JOIN "AdmissionApplication" app ON app.id = a."entityId"
      WHERE a.entity = 'AdmissionApplication'
        AND a.action IN ('SUBMIT_ADMISSION', 'SUBMIT_SERVICE_REQUEST')
        AND a."createdAt" >= (${start}::timestamptz AT TIME ZONE 'UTC')
        AND a."createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC')
      ORDER BY a."entityId", a."createdAt", a.id
    )
    SELECT
      COUNT(*) FILTER (WHERE today.action = 'SUBMIT_ADMISSION') AS studies,
      COUNT(*) FILTER (WHERE today.action = 'SUBMIT_SERVICE_REQUEST') AS services
    FROM today
    WHERE NOT EXISTS (
      SELECT 1 FROM "AuditLog" previous
      WHERE previous.entity = 'AdmissionApplication'
        AND previous."entityId" = today."entityId"
        AND previous.action IN ('SUBMIT_ADMISSION', 'SUBMIT_SERVICE_REQUEST')
        AND previous."createdAt" < (${start}::timestamptz AT TIME ZONE 'UTC')
    )
  `
  const submittedAdmissionsToday = checkedCount(rows[0]?.studies)
  const submittedServicesToday = checkedCount(rows[0]?.services)
  return { submittedAdmissionsToday, submittedServicesToday,
    submittedApplicationsToday: checkedCount(submittedAdmissionsToday + submittedServicesToday) }
}

/** Resubmission is explicitly a separate event / count, never a new
 * application. More than one replacement of the same request is one
 * affected request for that day. */
export async function readResubmittedApplicationDay({ start, end }: DayBounds) {
  const result = await db.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(DISTINCT a."entityId") AS count
    FROM "AuditLog" a
    INNER JOIN "AdmissionApplication" app ON app.id = a."entityId"
    WHERE a.entity = 'AdmissionApplication' AND a.action = 'RESUBMIT_ADMISSION_DOCUMENTS'
      AND a."createdAt" >= (${start}::timestamptz AT TIME ZONE 'UTC')
        AND a."createdAt" < (${end}::timestamptz AT TIME ZONE 'UTC')
  `
  return checkedCount(result[0]?.count)
}

/** Current ready-for-review study requests whose application fee settled
 * today. A transfer proof is not a settled fee, and an incomplete or
 * already-advanced admission is not currently ready for initial review. */
export async function readReviewReadyAfterFeeDay({ start, end }: DayBounds) {
  const paidToday = { gte: start, lt: end }
  const rows = await db.admissionApplication.findMany({
    where: {
      status: 'UNDER_REVIEW',
      payments: { some: { purpose: 'APPLICATION_FEE', OR: [
        { status: 'PAID', paidAt: paidToday },
        { status: 'WAIVED', paidAt: paidToday },
        { status: 'WAIVED', paidAt: null, waiverApprovedAt: paidToday },
      ] } },
    },
    select: {
      programRef: { select: { slug: true, category: true, admissionRules: true } },
      files: { select: { docType: true } },
    },
  })
  return rows.filter(row =>
    row.programRef && isStudyAdmission(row) &&
    resolveProgramAdmissionDocumentRequirements(row.programRef, row.files.map(file => file.docType)).missingDocs.length === 0,
  ).length
}
