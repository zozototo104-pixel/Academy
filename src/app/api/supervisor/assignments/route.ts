import { enrollmentAcademicStart } from '@/lib/program-duration'
import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import type { Prisma } from '@prisma/client'
import { cohortSupervisorReadScope } from '@/lib/learning-cohort-supervision'
import { assignmentAdmissionOrder, currentAssignmentRosterPage } from '@/lib/supervisor-assignment-roster'
import { db } from '@/lib/db'
import { parseAssignmentScore } from '@/lib/assignment-score'
import { SubmissionChangedError, submissionChangedMessage } from '@/lib/assignment-submission-version'
import { assignmentDueAtWithRenewal, assignmentWindow, semesterOpenedAtFromApproval } from '@/lib/assignment-due-date'
import {
  assertSupervisorScope,
  loadSupervisorAssignmentDetail,
  analyzeAssignmentSubmission,
  gradeAssignmentSubmission,
} from '@/lib/supervisor-assignment-grading'

import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { respondWithSupervisorAssignmentAttachment } from '@/lib/supervisor-assignment-attachment'

export const runtime = 'nodejs'
export const maxDuration = 180

function asString(value: unknown, max = 4000): string {
  return String(value || '').trim().slice(0, max)
}

function statusFor(error: any): number {
  if (typeof error?.status === 'number') return error.status
  if (error?.message === 'UNAUTHORIZED') return 401
  if (error?.message === 'FORBIDDEN') return 403
  return 500
}

function publicMessage(error: any, fallback: string): string {
  const status = statusFor(error)
  if (status === 401) return 'يجب تسجيل الدخول'
  if (status === 403) return 'هذا التسليم ليس من طلابك المعيّنين لك'
  if (status === 404) return 'التسليم غير موجود'
  if (status === 422) return 'لا يوجد نص قابل للتحليل في هذا التسليم؛ راجع الملف المرفق يدوياً'
  if (String(error?.message || '').startsWith('REFERENCE_')) return 'تعذرت إعادة قراءة صفحات المرجع الأصلي؛ راجع ملف الكتاب يدوياً ولا تعتمد خصماً على الاستشهادات.'
  if (status === 409 && error?.message === 'SOURCE_REVIEW_REQUIRED') return 'تعذر التحقق من بعض الاستشهادات أو قراءة المرجع أو المرفق؛ راجع صفحات المصدر الأصلي وأكد مراجعتها قبل اعتماد الدرجة'
  if (status === 502) return 'تعذر التحليل بالذكاء الآن؛ حاول مرة أخرى بعد قليل أو صحّح يدوياً'
  if (status === 400) return 'بيانات التصحيح غير صالحة'
  return fallback
}

// GET /api/supervisor/assignments?submissionId=xxx — تفاصيل تسليم واحد ضمن نطاق المشرف فقط.
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    if (!['SUPERVISOR', 'ADMIN'].includes(user.role)) {
      return NextResponse.json({ error: 'هذه الصفحة مخصصة للمشرفين والإدارة' }, { status: 403 })
    }
    const mode = req.nextUrl.searchParams.get('mode')
    if (mode === 'roster') {
      const semester = Number(req.nextUrl.searchParams.get('semester'))
      const page = Number(req.nextUrl.searchParams.get('page') || 1)
      const cursor = req.nextUrl.searchParams.get('cursor') || null
      const pageSize = 20
      if (!Number.isInteger(semester) || semester < 1 || semester > 12 || !Number.isInteger(page) || page < 1 || page > 10000) {
        return NextResponse.json({ error: 'الفصل أو رقم الصفحة غير صالح' }, { status: 400 })
      }
      const programId = asString(req.nextUrl.searchParams.get('programId'), 80)
      if (!programId) return NextResponse.json({ error: 'البرنامج مطلوب' }, { status: 400 })
      const cohortId = asString(req.nextUrl.searchParams.get('cohortId'), 100)
      return await db.$transaction(async tx => {
        const cohortScope: Prisma.LearningCohortWhereInput | null = cohortId ? {
          id: cohortId, programId, status: { not: 'CANCELLED' }, activatedAt: { not: null },
          ...(user.role === 'ADMIN' ? {} : { OR: [
            cohortSupervisorReadScope(user.id),
            { plan: { status: 'APPROVED', supervisorId: user.id, supervisor: { role: 'SUPERVISOR', status: 'ACTIVE' } } },
          ] }),
        } : null
        if (cohortScope && !await tx.learningCohort.findFirst({ where: cohortScope, select: { id: true } })) {
          return NextResponse.json({ error: 'الدفعة غير متاحة' }, { status: 404 })
        }
        const scope: Prisma.EnrollmentWhereInput = {
          programId,
          status: { in: ['ACTIVE', 'COMPLETED'] },
          ...(cohortScope ? { cohortMemberships: { some: { releasedAt: null, cohort: cohortScope } } } : {}),
        }
        const direct = !cohortScope && user.role === 'SUPERVISOR'
          ? await currentAssignmentRosterPage(tx, { programId, supervisorId: user.id, cursor,
            offset: cursor ? 0 : (page - 1) * pageSize, take: pageSize + 1 })
          : null
        const [total, enrollments, assignments] = await Promise.all([
          direct ? direct.total : tx.enrollment.count({ where: scope }),
          tx.enrollment.findMany({
            where: direct ? { ...scope, id: { in: direct.ids } } : scope,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            ...(!direct ? (cursor ? { cursor: { id: cursor }, skip: 1 } : { skip: (page - 1) * pageSize }) : {}),
            take: pageSize + 1,
            select: {
              id: true, userId: true, createdAt: true, academicStartedAt: true, extensionDays: true,
              program: { select: { category: true, maxStudyDays: true, semestersCount: true } },
              user: { select: { name: true, ownedAdmissions: {
                where: { programId, ...(cohortScope && user.role === 'SUPERVISOR' ? { supervisorId: user.id } : {}) },
                orderBy: assignmentAdmissionOrder,
                take: 1,
                select: { fullName: true },
              } } },
            },
          }),
          tx.programAssignment.findMany({
            where: { programId, semester, status: 'PUBLISHED' },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, title: true, points: true, dueAt: true, dueDays: true, type: true, unitId: true },
          }),
        ])
        const hasMore = enrollments.length > pageSize
        const visibleEnrollments = enrollments.slice(0, pageSize)
        const nextCursor = hasMore ? visibleEnrollments[visibleEnrollments.length - 1]?.id ?? null : null
        const userIds = visibleEnrollments.map(enrollment => enrollment.userId)
        const now = new Date()
        const [submissions, units, approvals, renewals] = await Promise.all([
          userIds.length && assignments.length ? tx.assignmentSubmission.findMany({
            where: { userId: { in: userIds }, assignmentId: { in: assignments.map(a => a.id) } },
            select: { id: true, userId: true, assignmentId: true, status: true, score: true, submittedAt: true },
          }) : [],
          userIds.length && assignments.some(a => a.unitId)
            ? tx.unit.findMany({ where: { programId }, select: { id: true, semester: true, order: true } }) : [],
          semester > 1 && userIds.length && assignments.length ? tx.semesterResultApproval.findMany({
            where: { enrollmentId: { in: visibleEnrollments.map(e => e.id) }, semester: semester - 1 },
            select: { enrollmentId: true, decidedAt: true, updatedAt: true, createdAt: true },
          }) : [],
          userIds.length && assignments.length ? tx.programExtensionRequest.findMany({
            where: { enrollmentId: { in: visibleEnrollments.map(e => e.id) }, status: 'APPROVED', validUntil: { gt: now },
              OR: [{ semester: null }, { semester }] },
            orderBy: { validUntil: 'desc' }, select: { enrollmentId: true, semester: true, validUntil: true },
          }) : [],
        ])
        const openedAt = new Map(approvals.map(approval => [approval.enrollmentId, semesterOpenedAtFromApproval(approval)] as const))
        const byPair = new Map(submissions.map(s => [s.userId + ':' + s.assignmentId, s] as const))
        const students = visibleEnrollments.map(enrollment => ({
          admissionId: enrollment.id,
          userId: enrollment.userId,
          name: enrollment.user.ownedAdmissions[0]?.fullName || enrollment.user.name || 'طالب',
          assignments: assignments.map(a => {
            const sub = byPair.get(enrollment.userId + ':' + a.id)
            // Use the same published calendar as the student submission route,
            // without enforcing any new deadline or touching grading.
            // The student list also displays the latest active renewal for this
            // enrollment and semester (a null semester applies program-wide).
            const renewal = renewals.find(g => g.enrollmentId === enrollment.id
              && (g.semester === null || g.semester === semester) && g.validUntil && g.validUntil > now)
            const deadline = assignmentDueAtWithRenewal(assignmentWindow({
              enrolledAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays,
              semester, unitId: a.unitId, dueDays: a.dueDays, dueAtFixed: a.dueAt,
              program: enrollment.program, units, semesterOpenedAt: openedAt.get(enrollment.id),
            }).dueAt, renewal?.validUntil)
            return {
              id: a.id, title: a.title, points: a.points, type: a.type, dueAt: deadline,
              // A cohort roster is informational. It does not grant submission or grading access.
              submissionId: cohortScope ? null : sub?.id || null, score: cohortScope ? null : sub?.score ?? null,
              submittedAt: cohortScope ? null : sub?.submittedAt || null,
              status: sub?.status || (deadline && deadline < now ? 'OVERDUE' : 'NOT_SUBMITTED'),
            }
          }),
        }))
        return NextResponse.json({ semester, page, pageSize, total, totalPages: Math.ceil(total / pageSize), nextCursor, students },
          { headers: { 'Cache-Control': 'private, no-store' } })
      }, { isolationLevel: 'RepeatableRead' })
    }
    const submissionId = req.nextUrl.searchParams.get('submissionId') || ''
    if (!submissionId) return NextResponse.json({ error: 'معرف التسليم مطلوب' }, { status: 400 })
    if (mode === 'attachment') {
      return await respondWithSupervisorAssignmentAttachment(submissionId, user, {
        load: id => db.assignmentSubmission.findUnique({
          where: { id },
          select: {
            userId: true, assignment: { select: { programId: true } }, submittedAt: true,
            fileName: true, fileStorageKey: true, fileStorageProvider: true, size: true,
          },
        }),
        assertScope: assertSupervisorScope,
        read: getFileBufferFromStorageOrBase64,
      })
    }
    const detail = await loadSupervisorAssignmentDetail(submissionId, user)
    if (!detail) return NextResponse.json({ error: 'التسليم غير موجود' }, { status: 404 })
    return NextResponse.json({ detail })
  } catch (e: any) {
    console.error('supervisor assignments GET failed', { code: 'SUPERVISOR_ASSIGNMENTS_GET_FAILED', status: statusFor(e) })
    return NextResponse.json({ error: publicMessage(e, 'تعذر تحميل التسليم') }, { status: statusFor(e) })
  }
}

// POST /api/supervisor/assignments — { action: 'analyze' } مسودة فقط بلا حفظ،
// أو { action: 'grade' } اعتماد بشري يحفظ الدرجة والملاحظة.
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    if (!['SUPERVISOR', 'ADMIN'].includes(user.role)) {
      return NextResponse.json({ error: 'هذه الصفحة مخصصة للمشرفين والإدارة' }, { status: 403 })
    }
    const body = await req.json().catch(() => ({}))
    const action = asString(body.action, 30)
    const submissionId = asString(body.submissionId, 80)
    if (!submissionId) return NextResponse.json({ error: 'معرف التسليم مطلوب' }, { status: 400 })

    if (action === 'analyze') {
      const result = await analyzeAssignmentSubmission(submissionId, user)
      return NextResponse.json({ ...result, saved: false })
    }

    if (action === 'grade') {
      const score = parseAssignmentScore(body.score)
      const feedback = asString(body.feedback, 4000)
      const status = asString(body.status, 30).toUpperCase()
      if (!['GRADED', 'NEEDS_REVISION'].includes(status)) {
        return NextResponse.json({ error: 'حالة التصحيح غير صالحة' }, { status: 400 })
      }
      const updated = await gradeAssignmentSubmission(submissionId, user, {
        score,
        feedback,
        sourceReviewed: body.sourceReviewed === true,
        expectedSubmittedAt: body.expectedSubmittedAt,
        status: status as 'GRADED' | 'NEEDS_REVISION',
      })
      return NextResponse.json({ submission: updated })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (e: any) {
    if (e instanceof SubmissionChangedError) return NextResponse.json({ error: submissionChangedMessage, code: 'SUBMISSION_CHANGED' }, { status: 409 })
    console.error('supervisor assignments POST failed', { code: 'SUPERVISOR_ASSIGNMENTS_POST_FAILED', status: statusFor(e) })
    return NextResponse.json({ error: publicMessage(e, 'تعذر تنفيذ الطلب') }, { status: statusFor(e) })
  }
}
