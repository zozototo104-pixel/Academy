import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { invitationDisplayStatus } from '@/lib/comprehensive-exam-clock'
import { db } from '@/lib/db'
import { canModifyEnrollmentStudy, studyPeriodFields } from '@/lib/enrollment-status'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { openAttempt, submitAttempt } from '@/app/api/comprehensive-exams/attempt/handler'

// Bounds submit-request lifetime; see ATTEMPT_EXPIRY_SAFETY_MS in
// @/lib/comprehensive-exam-expiry (300s safety > 240s bound).
export const maxDuration = 240

const denied = () => NextResponse.json({ error: 'تعذّر تأكيد الدعوة لهذا الحساب والبرنامج.' }, { status: 403 })

async function access(req: NextRequest) {
  const user = await getCurrentUser()
  const programId = req.nextUrl.searchParams.get('programId')
  const enrollmentId = req.nextUrl.searchParams.get('enrollmentId')
  if (!user || !isVerifiedStudent(user) || !programId || !enrollmentId) return null
  const enrollment = await db.enrollment.findUnique({
    where: { userId_programId: { userId: user.id, programId } },
    include: { program: { select: studyPeriodFields } },
  })
  if (!enrollment || enrollment.id !== enrollmentId || !canModifyEnrollmentStudy(enrollment)) return null
  return { userId: user.id, status: 'APPROVED', exam: { programId } }
}

// Listing must never invoke the official token GET: it starts the clock.
export async function GET(req: NextRequest) {
  const candidate = await access(req)
  if (!candidate) return denied()
  const rows = await db.comprehensiveExamInvitation.findMany({
    where: { candidate, status: { in: ['PENDING', 'USED'] } },
    select: { id: true, expiresAt: true, status: true, attempt: { select: { status: true } },
      candidate: { select: { exam: { select: { title: true } } } } },
    orderBy: { createdAt: 'desc' },
  })
  const serverNow = new Date()
  return NextResponse.json({ serverNow, invitations: rows.map(row => ({
    id: row.id, title: row.candidate.exam.title, expiresAt: row.expiresAt,
    status: row.attempt?.status ?? invitationDisplayStatus(row.status, row.expiresAt, +serverNow),
  })) }, { headers: { 'Cache-Control': 'private, no-store' } })
}

// Keep the invitation credential server-side. The official handlers alone
// validate the window, claim/resume, grade and issue a result.
export async function POST(req: NextRequest) {
  // Stamp receipt before the session/enrollment/invitation reads so a
  // submission that arrived inside the exam grace period is not lost
  // to connector read delay. Server-generated only; never client data.
  const serverReceivedAtMs = Date.now()
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') return denied()
  const candidate = await access(req)
  const body = await req.json().catch(() => null)
  if (!candidate || typeof body?.invitationId !== 'string') return denied()
  const invitation = await db.comprehensiveExamInvitation.findFirst({
    where: { id: body.invitationId, candidate, status: { in: ['PENDING', 'USED'] } },
    select: { token: true, attempt: { select: { id: true } } },
  })
  if (!invitation) return denied()
  const url = new URL('/api/comprehensive-exams/attempt', req.url)
  if (body.action === 'open') {
    url.searchParams.set('token', invitation.token)
    return openAttempt(new NextRequest(url), serverReceivedAtMs)
  }
  if (body.action !== 'submit' || !invitation.attempt || invitation.attempt.id !== body.attemptId ||
      !Array.isArray(body.answers)) return denied()
  return submitAttempt(new NextRequest(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: invitation.token, answers: body.answers }),
  }), serverReceivedAtMs)
}
