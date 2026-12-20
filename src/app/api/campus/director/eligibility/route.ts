import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { directorCases, directorPreviewEnabled } from '@/lib/campus-director-eligibility'
import { db } from '@/lib/db'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const result = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })

export async function GET(request: NextRequest) {
  if (!directorPreviewEnabled({ VERCEL_ENV: process.env.VERCEL_ENV, AACT_CAMPUS_DIRECTOR_QA: process.env.AACT_CAMPUS_DIRECTOR_QA })) {
    return result({ code: 'DIRECTOR_DISABLED' }, 404)
  }

  try {
    const actor = await getCurrentUser()
    if (!actor) return result({ code: 'SIGN_IN_REQUIRED' }, 401)
    // Applicants with a verified account use the STUDENT role even before enrollment.
    // Do not treat a supervised student's case as a case authored by the supervisor.
    if (actor.status !== 'ACTIVE' || !isVerifiedStudent(actor)) return result({ code: 'DIRECTOR_SCOPE_UNAVAILABLE' }, 403)
    const limited = await campusRateLimitResponse(request, 'office', headers, 'director:' + actor.id)
    if (limited) return limited

    const [admissions, enrollments] = await Promise.all([
      db.admissionApplication.findMany({
        where: studentAdmissionOwnershipWhere(actor),
        select: { id: true, programId: true },
      }),
      db.enrollment.findMany({ where: { userId: actor.id }, select: { id: true, programId: true } }),
    ])
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }]
    const [installments, appeals] = await Promise.all([
      admissions.length ? db.tuitionInstallmentAppeal.findMany({
        where: { userId: actor.id, admissionId: { in: admissions.map(row => row.id) } },
        orderBy,
        distinct: ['admissionId'],
        select: { id: true, status: true, decidedAt: true, admissionId: true, programId: true },
      }) : [],
      enrollments.length ? db.reopenAppeal.findMany({
        where: { userId: actor.id, enrollmentId: { in: enrollments.map(row => row.id) } },
        orderBy,
        distinct: ['enrollmentId', 'semester', 'unitId'],
        select: { id: true, status: true, decidedAt: true, enrollmentId: true, programId: true, semester: true, unitId: true },
      }) : [],
    ])

    const cases = directorCases(installments, appeals, admissions, enrollments)
    // A case being selectable is not a booking, an approval, or a video token.
    return result({ code: cases.length ? 'DOCUMENTED_CASE_FOUND' : 'NO_DOCUMENTED_CASE', cases })
  } catch {
    return result({ code: 'DIRECTOR_CHECK_UNAVAILABLE' }, 503)
  }
}
