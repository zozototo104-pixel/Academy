import { enrollmentAcademicStart } from '@/lib/program-duration'
import { hasIssuedResultEvidence, issuedResultEvidence } from '@/lib/flexible-result-history'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { calculateSemesterAverages } from '@/lib/semester-grade'
import { collectSemesterApprovalBlockers, evaluateContextualFinality, storedSemesterApproval } from '@/lib/semester-approval'
import { summarizeSemesterDecision } from '@/lib/semester-decision'
import { isAactTestEmail } from '@/lib/prod-safety'
import {
  activatedCohortResultScope, flexibleSemesterVersion, currentResultRecommendation,
  RESULT_ENTITY, RESULT_RECOMMENDATION, resultKey,
} from '@/lib/flexible-semester-recommendation'

export const dynamic = 'force-dynamic'
const reply = (data: object, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const missing = () => reply({ error: 'لا توجد نتيجة دفعة ضمن تكليفك الحالي' }, 404)

async function handle(req: NextRequest, write: boolean) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'SUPERVISOR') return reply({ error: 'توصية الدفعة للمشرف الأكاديمي المكلّف فقط' }, 403)
    const body = write ? await req.json().catch(() => null) : null
    const read = (field: string) => write ? body?.[field] : req.nextUrl.searchParams.get(field)
    const userId = read('userId'), programId = read('programId'), semester = Number(read('semester'))
    const expectedVersion = body?.version
    if (typeof userId !== 'string' || !userId || userId.length > 120 || typeof programId !== 'string' || !programId || programId.length > 120 ||
      !Number.isSafeInteger(semester) || semester < 1 || semester > 12 ||
      (write && (typeof expectedVersion !== 'string' || !/^[a-f0-9]{64}$/.test(expectedVersion)))) {
      return reply({ error: 'بيانات التوصية غير صالحة' }, 400)
    }
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 400) : null
    return await db.$transaction(async tx => {
      if (write) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${userId} AND "programId" = ${programId} FOR UPDATE`
      const enrollment = await tx.enrollment.findUnique({
        where: { userId_programId: { userId, programId } },
        select: { id: true, userId: true, programId: true, createdAt: true, academicStartedAt: true, extensionDays: true, ...issuedResultEvidence,
          program: { select: { semestersCount: true, category: true, maxStudyDays: true } } },
      })
      if (!enrollment || (enrollment.program.semestersCount != null && semester > enrollment.program.semestersCount)) return missing()
      const scope = await activatedCohortResultScope(tx, enrollment)
      if (!scope?.membershipId || scope.supervisorId !== actor.id) return missing()
      if (hasIssuedResultEvidence(enrollment)) {
        const reason = 'هذه نتيجة تاريخية صدرت عنها شهادة ولا تستقبل توصية جديدة.'
        return reply(write ? { error: reason, code: 'FLEXIBLE_RESULT_ALREADY_ISSUED' } : {
          eligible: false, current: null, version: null, historicalResultLocked: true, reason,
        }, write ? 409 : 200)
      }
      const averages = await calculateSemesterAverages({ userId, programId, client: tx })
      const entry = averages.semesters.find(s => s.semester === semester)
      if (!entry || entry.average == null) return reply({ eligible: false, reason: 'النتيجة الرسمية غير متاحة بعد' }, write ? 409 : 200)
      const blockers = await collectSemesterApprovalBlockers(tx, { userId, programId, semester })
      const prior = await storedSemesterApproval(tx, enrollment.id, semester)
      const decision = !prior ? await summarizeSemesterDecision(tx, { enrollmentId: enrollment.id,
        programId, enrollmentCreatedAt: enrollmentAcademicStart(enrollment), extensionDays: enrollment.extensionDays, program: enrollment.program, semester }) : null
      const closureAllowed = Boolean(prior || decision?.closure.allowed)
      const final = entry.gradesComplete || (closureAllowed && (await evaluateContextualFinality(tx, { userId, programId, semester, entry })).final)
      const eligible = blockers.length === 0 && closureAllowed && final
      const version = await flexibleSemesterVersion(tx, enrollment, entry)
      const current = eligible ? await currentResultRecommendation(tx, enrollment, scope, entry) : null
      if (!write) return reply({ eligible, version, current, average: entry.average, components: entry.components, blockers,
        reason: eligible ? null : 'توجد درجات أو شروط إغلاق غير مكتملة' })
      if (!eligible || version !== expectedVersion) return reply({ error: 'لم تعد نسخة النتيجة صالحة للتوصية. حدّث الصفحة وراجع شروطها.' }, 409)
      if (current) return reply({ ok: true, current })
      const saved = await tx.auditLog.create({ data: {
        actorId: actor.id, actorName: actor.name, action: RESULT_RECOMMENDATION, entity: RESULT_ENTITY,
        entityId: resultKey(enrollment.id, semester), details: JSON.stringify({ version, membershipId: scope.membershipId, note }),
      }, select: { id: true, createdAt: true } })
      // Record the in-app alert and its delivery together with the recommendation.
      // A replay returns the current recommendation above, without a second alert.
      const admins = await tx.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, email: true } })
      const notices = admins.filter(admin => !isAactTestEmail(admin.email)).map(admin => ({
        recipientUserId: admin.id, idempotencyKey: `flexible-result-recommended:${saved.id}:${admin.id}`,
        kind: 'LEARNING_RESULT_RECOMMENDED', title: 'توصية بنتيجة فصل تنتظر المراجعة',
        body: `وصلت توصية بنتيجة الفصل ${semester} لإحدى الدفعات. راجع النتيجة الحالية ضمن متابعة الفصول قبل اتخاذ القرار.`,
        link: '/?view=admin&tab=certs',
      }))
      if (notices.length) {
        await tx.notificationOutbox.createMany({ data: notices.map(notice => ({
          ...notice, status: 'SENT', emailStatus: 'SKIPPED', sentAt: saved.createdAt,
        })) })
        await tx.notification.createMany({ data: notices.map(notice => ({
          userId: notice.recipientUserId, type: notice.kind, title: notice.title, body: notice.body, link: notice.link,
        })) })
      }
      return reply({ ok: true, current: { id: saved.id, version, recommendedAt: saved.createdAt, note } })
    }, { isolationLevel: 'Serializable' })
  } catch (error: unknown) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'يلزم تسجيل الدخول' }, 401)
    if (typeof error === 'object' && error && 'code' in error && error.code === 'P2034') return reply({ error: 'تغيرت النتيجة أثناء الطلب. حدّث الصفحة وأعد المراجعة.' }, 409)
    console.error('flexible semester recommendation', error)
    return reply({ error: 'تعذر التحقق من نتيجة الفصل' }, 503)
  }
}

export const GET = (req: NextRequest) => handle(req, false)
export const POST = (req: NextRequest) => handle(req, true)
